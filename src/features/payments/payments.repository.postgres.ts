import type { Queryable } from "../../infrastructure/database/database.types.js";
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
