import { randomUUID } from "node:crypto";

import type {
  Database,
  Queryable,
} from "../../infrastructure/database/database.types.js";
import { withTransaction } from "../../infrastructure/database/withTransaction.js";
import { insertEmail } from "../emails/emails.repository.postgres.js";
import {
  countCompletedOrder,
  uncountRefundedOrder,
} from "../orders/customerOrderCounts.postgres.js";
import type { Currency } from "../orders/orders.types.js";
import type { PaymentsRepository } from "./payments.repository.js";
import type {
  PaymentAttempt,
  PaymentAttemptKind,
  PaymentAttemptStatus,
} from "./payments.types.js";

type PaymentAttemptRow = {
  id: string;
  order_id: string;
  kind: PaymentAttemptKind;
  status: PaymentAttemptStatus;
  amount_minor: number;
  failure_reason: string | null;
  created_at: Date;
  completed_at: Date | null;
};

const mapPaymentAttemptRow = (row: PaymentAttemptRow): PaymentAttempt => ({
  id: row.id,
  orderId: row.order_id,
  kind: row.kind,
  status: row.status,
  amountMinor: row.amount_minor,
  failureReason: row.failure_reason,
  createdAt: row.created_at,
  completedAt: row.completed_at,
});

// Writes a new attempt: the payments outbox. Called in the transaction that
// asks for the payment, so the two are saved together or not at all.
export const insertPaymentAttempt = async (
  db: Queryable,
  attempt: PaymentAttempt,
): Promise<void> => {
  await db.query(
    `
      INSERT INTO payment_attempts (
        id, order_id, kind, status, amount_minor, created_at, updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $6)
    `,
    [
      attempt.id,
      attempt.orderId,
      attempt.kind,
      attempt.status,
      attempt.amountMinor,
      attempt.createdAt,
    ],
  );
};

// An order's attempts, oldest first.
export const findPaymentAttempts = async (
  db: Queryable,
  orderId: string,
): Promise<PaymentAttempt[]> => {
  const result = await db.query<PaymentAttemptRow>(
    `
      SELECT id, order_id, kind, status, amount_minor, failure_reason,
        created_at, completed_at
      FROM payment_attempts
      WHERE order_id = $1
      ORDER BY created_at, id
    `,
    [orderId],
  );

  return result.rows.map(mapPaymentAttemptRow);
};

type ClaimedAttemptRow = {
  id: string;
  order_id: string;
  kind: PaymentAttemptKind;
  amount_minor: number;
  currency: Currency;
  charge_reference: string | null;
};

type Dependencies = {
  database: Database;
};

export const createPostgresPaymentsRepository = ({
  database,
}: Dependencies): PaymentsRepository => ({
  claim: async (attemptId) => {
    const result = await database.query<ClaimedAttemptRow>(
      `
        UPDATE payment_attempts AS attempt
        SET status = 'processing', attempts = attempt.attempts + 1,
          updated_at = current_timestamp
        FROM orders
        WHERE attempt.id = $1
          AND orders.id = attempt.order_id
          AND attempt.status IN ('requested', 'processing')
        RETURNING attempt.id, attempt.order_id, attempt.kind,
          attempt.amount_minor, orders.currency,
          CASE WHEN attempt.kind = 'refund' THEN (
            SELECT charge.provider_reference
            FROM payment_attempts AS charge
            WHERE charge.order_id = attempt.order_id
              AND charge.kind = 'charge' AND charge.status = 'succeeded'
          ) END AS charge_reference
      `,
      [attemptId],
    );
    const row = result.rows[0];

    return row
      ? {
          id: row.id,
          orderId: row.order_id,
          kind: row.kind,
          amountMinor: row.amount_minor,
          currency: row.currency,
          chargeReference: row.charge_reference,
        }
      : null;
  },

  findStatus: async (attemptId) => {
    const result = await database.query<{ status: PaymentAttemptStatus }>(
      "SELECT status FROM payment_attempts WHERE id = $1",
      [attemptId],
    );

    return result.rows[0]?.status ?? null;
  },

  recordError: async (attemptId, error) => {
    await database.query(
      `
        UPDATE payment_attempts
        SET last_error = $2, updated_at = current_timestamp
        WHERE id = $1 AND status = 'processing'
      `,
      [attemptId, error],
    );
  },

  completeCharge: (attemptId, result) =>
    withTransaction(database, async (client) => {
      const succeeded = result.outcome === "succeeded";

      const attempt = await client.query<{
        order_id: string;
        amount_minor: number;
      }>(
        `
          UPDATE payment_attempts
          SET status = $2, provider_reference = $3, failure_reason = $4,
            completed_at = current_timestamp, updated_at = current_timestamp
          WHERE id = $1 AND status = 'processing'
          RETURNING order_id, amount_minor
        `,
        [
          attemptId,
          succeeded ? "succeeded" : "failed",
          succeeded ? result.reference : null,
          succeeded ? null : result.reason,
        ],
      );
      const orderId = attempt.rows[0]?.order_id;

      if (!orderId) {
        return {
          answered: false,
          orderUpdated: false,
          emailId: null,
          refundId: null,
        };
      }

      // Only an order still waiting for this payment changes.
      const order = await client.query(
        `
          UPDATE orders
          SET status = $2, payment_status = $3, updated_at = current_timestamp
          WHERE id = $1 AND status = 'pending'
            AND payment_status = 'processing'
        `,
        [
          orderId,
          succeeded ? "completed" : "pending",
          succeeded ? "paid" : "failed",
        ],
      );

      const orderUpdated = order.rowCount === 1;

      if (!succeeded) {
        return { answered: true, orderUpdated, emailId: null, refundId: null };
      }

      if (!orderUpdated) {
        // The money was taken for an order that expired meanwhile (the
        // provider was down, and the charge was sent again later): it is
        // given back. The order stays abandoned.
        const expired = await client.query(
          `
            UPDATE orders
            SET payment_status = 'refund_pending',
              updated_at = current_timestamp
            WHERE id = $1 AND status = 'abandoned'
              AND payment_status = 'expired'
          `,
          [orderId],
        );

        if (expired.rowCount !== 1) {
          return {
            answered: true,
            orderUpdated: false,
            emailId: null,
            refundId: null,
          };
        }

        const refundId = randomUUID();

        await insertPaymentAttempt(client, {
          id: refundId,
          orderId,
          kind: "refund",
          status: "requested",
          amountMinor: attempt.rows[0]!.amount_minor,
          failureReason: null,
          createdAt: new Date(),
          completedAt: null,
        });

        return { answered: true, orderUpdated: false, emailId: null, refundId };
      }

      await countCompletedOrder(client, orderId);

      const emailId = randomUUID();

      await insertEmail(client, {
        id: emailId,
        orderId,
        type: "order_confirmation",
      });

      return { answered: true, orderUpdated, emailId, refundId: null };
    }),

  completeRefund: (attemptId, result) =>
    withTransaction(database, async (client) => {
      const attempt = await client.query<{ order_id: string }>(
        `
          UPDATE payment_attempts
          SET status = 'succeeded', provider_reference = $2,
            completed_at = current_timestamp, updated_at = current_timestamp
          WHERE id = $1 AND status = 'processing'
          RETURNING order_id
        `,
        [attemptId, result.reference],
      );
      const orderId = attempt.rows[0]?.order_id;

      if (!orderId) {
        return { answered: false, orderUpdated: false, emailId: null };
      }

      // The order keeps its status: it was completed (or abandoned, for a
      // charge that came too late), then refunded.
      const order = await client.query(
        `
          UPDATE orders
          SET payment_status = 'refunded', updated_at = current_timestamp
          WHERE id = $1 AND payment_status = 'refund_pending'
        `,
        [orderId],
      );

      if (order.rowCount !== 1) {
        return { answered: true, orderUpdated: false, emailId: null };
      }

      await uncountRefundedOrder(client, orderId);

      const emailId = randomUUID();

      await insertEmail(client, {
        id: emailId,
        orderId,
        type: "refund_confirmation",
      });

      return { answered: true, orderUpdated: true, emailId };
    }),

  markDead: async (attemptId, error) => {
    await database.query(
      `
        UPDATE payment_attempts
        SET status = 'dead', dead_at = current_timestamp, last_error = $2,
          updated_at = current_timestamp
        WHERE id = $1 AND status IN ('requested', 'processing')
      `,
      [attemptId, error],
    );
  },

  takeStale: async (olderThanMs, limit) => {
    const result = await database.query<{ id: string }>(
      `
        UPDATE payment_attempts
        SET updated_at = current_timestamp
        WHERE id IN (
          SELECT id
          FROM payment_attempts
          WHERE status IN ('requested', 'processing')
            AND updated_at <= current_timestamp - $1 * interval '1 millisecond'
          ORDER BY updated_at
          LIMIT $2
          FOR UPDATE SKIP LOCKED
        )
        RETURNING id
      `,
      [olderThanMs, limit],
    );

    return result.rows.map((row) => row.id);
  },

  requeueDead: async (maxRedrives, limit) => {
    const result = await database.query<{ id: string }>(
      `
        UPDATE payment_attempts
        SET status = 'requested', redrive_count = redrive_count + 1,
          attempts = 0, updated_at = current_timestamp
        WHERE id IN (
          SELECT id
          FROM payment_attempts
          WHERE status = 'dead' AND redrive_count < $1
          ORDER BY updated_at
          LIMIT $2
          FOR UPDATE SKIP LOCKED
        )
        RETURNING id
      `,
      [maxRedrives, limit],
    );

    return result.rows.map((row) => row.id);
  },

  countDead: async (maxRedrives) => {
    const result = await database.query<{ waiting: number; given_up: number }>(
      `
        SELECT
          count(*) FILTER (WHERE redrive_count < $1)::integer AS waiting,
          count(*) FILTER (WHERE redrive_count >= $1)::integer AS given_up
        FROM payment_attempts
        WHERE status = 'dead'
      `,
      [maxRedrives],
    );
    const row = result.rows[0]!;

    return { waiting: row.waiting, givenUp: row.given_up };
  },
});
