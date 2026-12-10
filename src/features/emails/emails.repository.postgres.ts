import type { Database } from "../../infrastructure/database/database.types.js";
import type { EmailsRepository } from "./emails.repository.js";
import type { EmailStatus, EmailType } from "./emails.types.js";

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
});
