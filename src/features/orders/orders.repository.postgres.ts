import type {
  Database,
  Queryable,
} from "../../infrastructure/database/database.types.js";
import { toContainsPattern } from "../../infrastructure/database/toContainsPattern.js";
import { withTransaction } from "../../infrastructure/database/withTransaction.js";
import {
  findOrderEmail,
  insertEmail,
} from "../emails/emails.repository.postgres.js";
import {
  findPaymentAttempts,
  insertPaymentAttempt,
} from "../payments/payments.repository.postgres.js";
import type { PaymentAttempt } from "../payments/payments.types.js";
import type { ProductCategory } from "../products/products.types.js";
import {
  countAbandonedOrders,
  countCompletedOrder,
} from "./customerOrderCounts.postgres.js";
import type {
  ExpiredOrder,
  OrdersRepository,
  OrdersStore,
} from "./orders.repository.js";
import type {
  ConfirmationEmail,
  Country,
  Coupon,
  Currency,
  Order,
  OrderableProduct,
  OrderLine,
  OrderStatus,
  OrderListItem,
  OrdersListQuery,
  PaymentStatus,
} from "./orders.types.js";

// PostgreSQL returns numeric columns as strings ("12.50").
const percentageToBasisPoints = (value: string) =>
  Math.round(Number(value) * 100);

const basisPointsToPercentage = (basisPoints: number) =>
  (basisPoints / 100).toFixed(2);

type CustomerRow = {
  id: string;
  email: string;
  delivery_country: Country;
  order_currency: Currency;
};

type ProductRow = {
  id: string;
  name: string;
  in_stock: number;
  allow_selling_when_out_of_stock: boolean;
  category: ProductCategory | null;
  price_gbp_minor: number | null;
  price_eur_minor: number | null;
};

type CouponRow = {
  id: string;
  code: string;
  expired: boolean;
  discount_percentage: string;
  category: ProductCategory | null;
  used_by_order_id: string | null;
};

type AmountColumns = {
  subtotal_minor: number;
  discount_minor: number;
  vat_minor: number;
  total_minor: number;
};

// An order with its customer's email and its coupon's terms, joined.
type OrderRow = AmountColumns & {
  id: string;
  customer_id: string;
  customer_email: string;
  delivery_country: Country;
  currency: Currency;
  vat_rate: string;
  coupon_code: string | null;
  coupon_discount_percentage: string | null;
  coupon_category: ProductCategory | null;
  status: OrderStatus;
  payment_status: PaymentStatus;
  expires_at: Date;
  created_at: Date;
};

type OrderItemRow = AmountColumns & {
  product_id: string;
  product_name: string;
  product_category: ProductCategory | null;
  unit_price_minor: number;
  quantity: number;
};

type OrderListRow = {
  id: string;
  customer_email: string;
  currency: Currency;
  coupon_code: string | null;
  item_count: number;
  discount_minor: number;
  total_minor: number;
  status: OrderStatus;
  payment_status: PaymentStatus;
  expires_at: Date;
  created_at: Date;
};

// The conditions shared by the list's page and count queries.
const listFilters = ({ customer, status, paymentStatus }: OrdersListQuery) => {
  const params: unknown[] = [];
  const conditions: string[] = [];

  if (customer) {
    // Emails are stored lowercased, so this matches any case.
    params.push(toContainsPattern(customer));
    conditions.push(`customers.email LIKE $${params.length}`);
  }

  if (status) {
    params.push(status);
    conditions.push(`orders.status = $${params.length}`);
  }

  if (paymentStatus) {
    params.push(paymentStatus);
    conditions.push(`orders.payment_status = $${params.length}`);
  }

  return {
    params,
    where: conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "",
  };
};

const mapOrderListRow = (row: OrderListRow): OrderListItem => ({
  id: row.id,
  customerEmail: row.customer_email,
  currency: row.currency,
  couponCode: row.coupon_code,
  itemCount: row.item_count,
  discountMinor: row.discount_minor,
  totalMinor: row.total_minor,
  status: row.status,
  paymentStatus: row.payment_status,
  expiresAt: row.expires_at,
  createdAt: row.created_at,
});

const mapCouponRow = (row: CouponRow): Coupon => ({
  id: row.id,
  code: row.code,
  expired: row.expired,
  discountBasisPoints: percentageToBasisPoints(row.discount_percentage),
  category: row.category,
  usedByOrderId: row.used_by_order_id,
});

const mapItemRow = (row: OrderItemRow): OrderLine => ({
  productId: row.product_id,
  productName: row.product_name,
  productCategory: row.product_category,
  unitPriceMinor: row.unit_price_minor,
  quantity: row.quantity,
  subtotalMinor: row.subtotal_minor,
  discountMinor: row.discount_minor,
  vatMinor: row.vat_minor,
  totalMinor: row.total_minor,
});

const mapOrderRow = (
  row: OrderRow,
  items: OrderItemRow[],
  payments: PaymentAttempt[],
  confirmationEmail: ConfirmationEmail | null,
  refundEmail: ConfirmationEmail | null,
): Order => ({
  id: row.id,
  customerId: row.customer_id,
  customerEmail: row.customer_email,
  deliveryCountry: row.delivery_country,
  currency: row.currency,
  vatBasisPoints: percentageToBasisPoints(row.vat_rate),
  coupon:
    row.coupon_code === null || row.coupon_discount_percentage === null
      ? null
      : {
          code: row.coupon_code,
          discountBasisPoints: percentageToBasisPoints(
            row.coupon_discount_percentage,
          ),
          category: row.coupon_category,
        },
  lines: items.map(mapItemRow),
  subtotalMinor: row.subtotal_minor,
  discountMinor: row.discount_minor,
  vatMinor: row.vat_minor,
  totalMinor: row.total_minor,
  status: row.status,
  paymentStatus: row.payment_status,
  expiresAt: row.expires_at,
  createdAt: row.created_at,
  payments,
  confirmationEmail,
  refundEmail,
});

const createStore = (db: Queryable): OrdersStore => ({
  findCustomerByEmail: async (email) => {
    const result = await db.query<CustomerRow>(
      `
        SELECT id, email, delivery_country, order_currency
        FROM customers
        WHERE email = $1
      `,
      [email],
    );
    const row = result.rows[0];

    return row
      ? {
          id: row.id,
          email: row.email,
          deliveryCountry: row.delivery_country,
          orderCurrency: row.order_currency,
        }
      : null;
  },

  findProducts: async (productIds, { lock = false } = {}) => {
    // Locked in id order, so two orders for the same products wait for
    // each other instead of deadlocking.
    const result = await db.query<ProductRow>(
      `
        SELECT id, name, in_stock, allow_selling_when_out_of_stock, category,
          price_gbp_minor, price_eur_minor
        FROM products
        WHERE id = ANY($1::text[])
        ORDER BY id
        ${lock ? "FOR UPDATE" : ""}
      `,
      [productIds],
    );

    return result.rows.map((row): OrderableProduct => ({
      id: row.id,
      name: row.name,
      inStock: row.in_stock,
      allowSellingWhenOutOfStock: row.allow_selling_when_out_of_stock,
      category: row.category,
      priceGbpMinor: row.price_gbp_minor,
      priceEurMinor: row.price_eur_minor,
    }));
  },

  findCoupon: async (customerId, code, { lock = false } = {}) => {
    // Codes are unique per customer exactly as stored; two that differ only
    // in case would both match here, so the exact one wins.
    const result = await db.query<CouponRow>(
      `
        SELECT id, code, expired, discount_percentage, category,
          used_by_order_id
        FROM discount_coupons
        WHERE customer_id = $1 AND upper(code) = upper($2)
        ORDER BY code = $2 DESC
        LIMIT 1
        ${lock ? "FOR UPDATE" : ""}
      `,
      [customerId, code],
    );
    const row = result.rows[0];

    return row ? mapCouponRow(row) : null;
  },

  findCoupons: async (customerId) => {
    const result = await db.query<CouponRow>(
      `
        SELECT id, code, expired, discount_percentage, category,
          used_by_order_id
        FROM discount_coupons
        WHERE customer_id = $1
        ORDER BY code
      `,
      [customerId],
    );

    return result.rows.map(mapCouponRow);
  },

  insertOrder: async (order, idempotencyKey) => {
    await db.query(
      `
        INSERT INTO orders (
          id, customer_id, delivery_country, currency, vat_rate, coupon_code,
          subtotal_minor, discount_minor, vat_minor, total_minor,
          status, payment_status, expires_at, idempotency_key, created_at,
          updated_at
        )
        VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
          $15
        )
      `,
      [
        order.id,
        order.customerId,
        order.deliveryCountry,
        order.currency,
        basisPointsToPercentage(order.vatBasisPoints),
        order.coupon?.code ?? null,
        order.subtotalMinor,
        order.discountMinor,
        order.vatMinor,
        order.totalMinor,
        order.status,
        order.paymentStatus,
        order.expiresAt,
        idempotencyKey,
        order.createdAt,
      ],
    );

    // One statement for every item: each column travels as an array.
    const column = <T>(pick: (line: OrderLine) => T) => order.lines.map(pick);

    await db.query(
      `
        INSERT INTO order_items (
          order_id, line_number, product_id, product_name, product_category,
          unit_price_minor, quantity,
          subtotal_minor, discount_minor, vat_minor, total_minor
        )
        SELECT $1::uuid, item.*
        FROM unnest(
          $2::smallint[], $3::text[], $4::text[], $5::text[],
          $6::integer[], $7::integer[],
          $8::integer[], $9::integer[], $10::integer[], $11::integer[]
        ) AS item
      `,
      [
        order.id,
        order.lines.map((_line, index) => index + 1),
        column((line) => line.productId),
        column((line) => line.productName),
        column((line) => line.productCategory),
        column((line) => line.unitPriceMinor),
        column((line) => line.quantity),
        column((line) => line.subtotalMinor),
        column((line) => line.discountMinor),
        column((line) => line.vatMinor),
        column((line) => line.totalMinor),
      ],
    );
  },

  reserveStock: async (lines) => {
    await db.query(
      `
        UPDATE products
        SET in_stock = products.in_stock - ordered.quantity,
          updated_at = current_timestamp
        FROM unnest($1::text[], $2::integer[]) AS ordered(id, quantity)
        WHERE products.id = ordered.id
      `,
      [lines.map((line) => line.productId), lines.map((line) => line.quantity)],
    );
  },

  markCouponUsed: async (couponId, orderId) => {
    await db.query(
      `
        UPDATE discount_coupons
        SET used_by_order_id = $2, updated_at = current_timestamp
        WHERE id = $1
      `,
      [couponId, orderId],
    );
  },

  countCompletedOrder: (orderId) => countCompletedOrder(db, orderId),

  insertConfirmationEmail: (emailId, orderId) =>
    insertEmail(db, { id: emailId, orderId, type: "order_confirmation" }),

  insertPaymentAttempt: (attempt) => insertPaymentAttempt(db, attempt),

  findOrderPaymentState: async (orderId, { lock = false } = {}) => {
    const result = await db.query<{
      id: string;
      status: OrderStatus;
      payment_status: PaymentStatus;
      total_minor: number;
      expires_at: Date;
    }>(
      `
        SELECT id, status, payment_status, total_minor, expires_at
        FROM orders
        WHERE id = $1
        ${lock ? "FOR UPDATE" : ""}
      `,
      [orderId],
    );
    const row = result.rows[0];

    return row
      ? {
          id: row.id,
          status: row.status,
          paymentStatus: row.payment_status,
          totalMinor: row.total_minor,
          expiresAt: row.expires_at,
        }
      : null;
  },

  findSucceededCharge: async (orderId) => {
    const result = await db.query<{
      amount_minor: number;
      completed_at: Date;
    }>(
      `
        SELECT amount_minor, completed_at
        FROM payment_attempts
        WHERE order_id = $1 AND kind = 'charge' AND status = 'succeeded'
      `,
      [orderId],
    );
    const row = result.rows[0];

    return row
      ? { amountMinor: row.amount_minor, completedAt: row.completed_at }
      : null;
  },

  setPaymentStatus: async (orderId, paymentStatus) => {
    await db.query(
      `
        UPDATE orders
        SET payment_status = $2, updated_at = current_timestamp
        WHERE id = $1
      `,
      [orderId, paymentStatus],
    );
  },

  findOrderById: async (orderId) => {
    const [orderResult, itemsResult, payments, confirmationEmail, refundEmail] =
      await Promise.all([
        db.query<OrderRow>(
          `
          SELECT orders.id, orders.customer_id,
            customers.email AS customer_email,
            orders.delivery_country, orders.currency, orders.vat_rate,
            orders.coupon_code,
            coupon.discount_percentage AS coupon_discount_percentage,
            coupon.category AS coupon_category,
            orders.subtotal_minor, orders.discount_minor, orders.vat_minor,
            orders.total_minor, orders.status, orders.payment_status,
            orders.expires_at, orders.created_at
          FROM orders
          JOIN customers ON customers.id = orders.customer_id
          LEFT JOIN discount_coupons AS coupon
            ON coupon.customer_id = orders.customer_id
            AND coupon.code = orders.coupon_code
          WHERE orders.id = $1
        `,
          [orderId],
        ),
        db.query<OrderItemRow>(
          `
          SELECT product_id, product_name, product_category, unit_price_minor,
            quantity, subtotal_minor, discount_minor, vat_minor, total_minor
          FROM order_items
          WHERE order_id = $1
          ORDER BY line_number
        `,
          [orderId],
        ),
        findPaymentAttempts(db, orderId),
        findOrderEmail(db, orderId, "order_confirmation"),
        findOrderEmail(db, orderId, "refund_confirmation"),
      ]);
    const row = orderResult.rows[0];

    return row
      ? mapOrderRow(
          row,
          itemsResult.rows,
          payments,
          confirmationEmail,
          refundEmail,
        )
      : null;
  },

  findOrderIdByIdempotencyKey: async (key) => {
    const result = await db.query<{ id: string }>(
      "SELECT id FROM orders WHERE idempotency_key = $1",
      [key],
    );

    return result.rows[0]?.id ?? null;
  },

  listOrders: async (query) => {
    const { params, where } = listFilters(query);
    const from = `
      FROM orders
      JOIN customers ON customers.id = orders.customer_id
      ${where}
    `;

    // Offset paging: orders are few enough for a count and an OFFSET.
    // The id breaks ties between orders placed at the same moment.
    const [pageResult, countResult] = await Promise.all([
      db.query<OrderListRow>(
        `
          SELECT orders.id, customers.email AS customer_email,
            orders.currency, orders.coupon_code,
            (
              SELECT sum(quantity) FROM order_items
              WHERE order_items.order_id = orders.id
            )::integer AS item_count,
            orders.discount_minor, orders.total_minor, orders.status,
            orders.payment_status, orders.expires_at, orders.created_at
          ${from}
          ORDER BY orders.created_at DESC, orders.id DESC
          LIMIT $${params.length + 1}
          OFFSET $${params.length + 2}
        `,
        [...params, query.pageSize, (query.page - 1) * query.pageSize],
      ),
      db.query<{ count: number }>(
        `SELECT count(*)::integer AS count ${from}`,
        params,
      ),
    ]);

    return {
      items: pageResult.rows.map(mapOrderListRow),
      totalItems: countResult.rows[0]?.count ?? 0,
    };
  },
});

// Gives back what the orders took when they were placed: their units to
// stock and their coupons to their customers.
const releaseOrders = async (db: Queryable, orderIds: string[]) => {
  // Locked in id order, as placing an order locks them, so the two wait for
  // each other instead of deadlocking.
  await db.query(
    `
      SELECT id
      FROM products
      WHERE id IN (
        SELECT product_id FROM order_items WHERE order_id = ANY($1::uuid[])
      )
      ORDER BY id
      FOR UPDATE
    `,
    [orderIds],
  );
  await db.query(
    `
      UPDATE products
      SET in_stock = products.in_stock + returned.quantity,
        updated_at = current_timestamp
      FROM (
        SELECT product_id, sum(quantity)::integer AS quantity
        FROM order_items
        WHERE order_id = ANY($1::uuid[])
        GROUP BY product_id
      ) AS returned
      WHERE products.id = returned.product_id
    `,
    [orderIds],
  );
  await db.query(
    `
      UPDATE discount_coupons
      SET used_by_order_id = NULL, updated_at = current_timestamp
      WHERE used_by_order_id = ANY($1::uuid[])
    `,
    [orderIds],
  );
};

type Dependencies = {
  database: Database;
};

export const createPostgresOrdersRepository = ({
  database,
}: Dependencies): OrdersRepository => ({
  ...createStore(database),
  transaction: (work) =>
    withTransaction(database, (client) => work(createStore(client))),

  expireOverdue: ({ graceMs, limit }) =>
    withTransaction(database, async (client) => {
      // The order's row is locked first: a payment answered at the same
      // time waits, then finds the order no longer waiting for it.
      const result = await client.query<{ id: string; customer_id: string }>(
        `
          WITH overdue AS (
            SELECT id
            FROM orders
            WHERE status = 'pending'
              AND expires_at <= current_timestamp
              AND (
                payment_status <> 'processing'
                OR expires_at <= current_timestamp
                  - $1 * interval '1 millisecond'
              )
            ORDER BY expires_at
            LIMIT $2
            FOR UPDATE SKIP LOCKED
          )
          UPDATE orders
          SET status = 'abandoned', payment_status = 'expired',
            updated_at = current_timestamp
          FROM overdue
          WHERE orders.id = overdue.id
          RETURNING orders.id, orders.customer_id
        `,
        [graceMs, limit],
      );
      const expired = result.rows.map((row): ExpiredOrder => ({
        id: row.id,
        customerId: row.customer_id,
      }));

      if (expired.length > 0) {
        const orderIds = expired.map((order) => order.id);

        await releaseOrders(client, orderIds);
        await countAbandonedOrders(client, orderIds);
      }

      return expired;
    }),
});
