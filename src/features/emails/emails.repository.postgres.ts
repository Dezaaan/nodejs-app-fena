import type {
  Database,
  Queryable,
} from "../../infrastructure/database/database.types.js";
import type { EmailsRepository } from "./emails.repository.js";
import type { EmailStatus, EmailType } from "./emails.types.js";

// Writes a new email, pending: the emails outbox. Called in the
// transaction that pays the order, so the order is never paid without its
// confirmation being asked for.
export const insertEmail = async (
  db: Queryable,
  email: { id: string; orderId: string; type: EmailType },
): Promise<void> => {
  await db.query(
    `
      INSERT INTO email_notifications (id, order_id, type)
      VALUES ($1, $2, $3)
    `,
    [email.id, email.orderId, email.type],
  );
};

// The order's email of this type, if it has one yet.
export const findOrderEmail = async (
  db: Queryable,
  orderId: string,
  type: EmailType,
): Promise<{ status: EmailStatus; sentAt: Date | null } | null> => {
  const result = await db.query<{ status: EmailStatus; sent_at: Date | null }>(
    `
      SELECT status, sent_at
      FROM email_notifications
      WHERE order_id = $1 AND type = $2
    `,
    [orderId, type],
  );
  const row = result.rows[0];

  return row ? { status: row.status, sentAt: row.sent_at } : null;
};

type Dependencies = {
  database: Database;
};

export const createPostgresEmailsRepository = ({
  database,
}: Dependencies): EmailsRepository => ({
  claim: async (emailId) => {
    const result = await database.query<{
      id: string;
      order_id: string;
      type: EmailType;
    }>(
      `
        UPDATE email_notifications
        SET status = 'sending', attempts = attempts + 1,
          updated_at = current_timestamp
        WHERE id = $1 AND status IN ('pending', 'sending')
        RETURNING id, order_id, type
      `,
      [emailId],
    );
    const row = result.rows[0];

    return row ? { id: row.id, orderId: row.order_id, type: row.type } : null;
  },

  findStatus: async (emailId) => {
    const result = await database.query<{ status: EmailStatus }>(
      "SELECT status FROM email_notifications WHERE id = $1",
      [emailId],
    );

    return result.rows[0]?.status ?? null;
  },

  recordError: async (emailId, error) => {
    await database.query(
      `
        UPDATE email_notifications
        SET last_error = $2, updated_at = current_timestamp
        WHERE id = $1 AND status = 'sending'
      `,
      [emailId, error],
    );
  },

  markSent: async (emailId) => {
    const result = await database.query(
      `
        UPDATE email_notifications
        SET status = 'sent', sent_at = current_timestamp,
          updated_at = current_timestamp
        WHERE id = $1 AND status = 'sending'
      `,
      [emailId],
    );

    return result.rowCount === 1;
  },

  findOrderEmail: async (orderId, type) => {
    const result = await database.query<{
      email_id: string | null;
      status: EmailStatus | null;
      sent_at: Date | null;
    }>(
      `
        SELECT email.id AS email_id, email.status, email.sent_at
        FROM orders
        LEFT JOIN email_notifications AS email
          ON email.order_id = orders.id AND email.type = $2
        WHERE orders.id = $1
      `,
      [orderId, type],
    );
    const row = result.rows[0];

    if (!row) return null;

    return {
      email:
        row.email_id && row.status
          ? { id: row.email_id, status: row.status, sentAt: row.sent_at }
          : null,
    };
  },

  markDead: async (emailId, error) => {
    await database.query(
      `
        UPDATE email_notifications
        SET status = 'dead', dead_at = current_timestamp, last_error = $2,
          updated_at = current_timestamp
        WHERE id = $1 AND status IN ('pending', 'sending')
      `,
      [emailId, error],
    );
  },

  takeStale: async (olderThanMs, limit) => {
    const result = await database.query<{ id: string }>(
      `
        UPDATE email_notifications
        SET updated_at = current_timestamp
        WHERE id IN (
          SELECT id
          FROM email_notifications
          WHERE status IN ('pending', 'sending')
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
        UPDATE email_notifications
        SET status = 'pending', redrive_count = redrive_count + 1,
          attempts = 0, updated_at = current_timestamp
        WHERE id IN (
          SELECT id
          FROM email_notifications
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
        FROM email_notifications
        WHERE status = 'dead'
      `,
      [maxRedrives],
    );
    const row = result.rows[0]!;

    return { waiting: row.waiting, givenUp: row.given_up };
  },
});
