import type { Database } from "../../infrastructure/database/database.types.js";

export const resetDatabase = async (database: Database): Promise<void> => {
  await database.query(
    "TRUNCATE TABLE refresh_tokens, users, email_notifications, payment_attempts, order_items, orders, discount_coupons, customers, products CASCADE",
  );
};
