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

// A completed order was refunded: it no longer counts among its customer's
// completed orders. An abandoned order refunded (a charge that came after
// it expired) was never counted. Never below 0, for counts that came from
// the existing system.
export const uncountRefundedOrder = async (
  db: Queryable,
  orderId: string,
): Promise<void> => {
  await db.query(
    `
      UPDATE customers
      SET completed_orders_count = greatest(
          customers.completed_orders_count - 1, 0
        ),
        updated_at = current_timestamp
      FROM orders
      WHERE orders.id = $1 AND orders.status = 'completed'
        AND customers.id = orders.customer_id
    `,
    [orderId],
  );
};

// The orders expired unpaid: each one's customer has one more abandoned
// order. Customers are locked in id order, so two runs at once wait for
// each other instead of deadlocking.
export const countAbandonedOrders = async (
  db: Queryable,
  orderIds: string[],
): Promise<void> => {
  await db.query(
    `
      SELECT id
      FROM customers
      WHERE id IN (SELECT customer_id FROM orders WHERE id = ANY($1::uuid[]))
      ORDER BY id
      FOR UPDATE
    `,
    [orderIds],
  );
  await db.query(
    `
      UPDATE customers
      SET abandoned_orders_count = customers.abandoned_orders_count
          + abandoned.count,
        updated_at = current_timestamp
      FROM (
        SELECT customer_id, count(*)::integer AS count
        FROM orders
        WHERE id = ANY($1::uuid[])
        GROUP BY customer_id
      ) AS abandoned
      WHERE customers.id = abandoned.customer_id
    `,
    [orderIds],
  );
};
