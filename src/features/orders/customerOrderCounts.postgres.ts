import type { Queryable } from "../../infrastructure/database/database.types.js";

// The customer's counts of completed and abandoned orders came from the
// existing system, and the Orders module keeps them up to date. Each is
// changed in the transaction that changes the order's status, so the count
// and the order never disagree.

// The order was paid: its customer has one more completed order.
export const countCompletedOrder = async (
  db: Queryable,
  orderId: string,
): Promise<void> => {
  await db.query(
    `
      UPDATE customers
      SET completed_orders_count = customers.completed_orders_count + 1,
        updated_at = current_timestamp
      FROM orders
      WHERE orders.id = $1 AND customers.id = orders.customer_id
    `,
    [orderId],
  );
};
