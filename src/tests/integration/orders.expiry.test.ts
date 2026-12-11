import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createPostgresOrdersRepository } from "../../features/orders/orders.repository.postgres.js";
import { createOrdersService } from "../../features/orders/orders.service.js";
import { createTestDatabase } from "../helpers/createTestDatabase.js";
import { createTestLogger } from "../helpers/createTestLogger.js";
import { resetDatabase } from "../helpers/resetDatabase.js";

// Expiring unpaid orders against the test database, as the maintenance
// worker runs it.

const database = createTestDatabase();

const createService = () =>
  createOrdersService({
    ordersRepository: createPostgresOrdersRepository({ database }),
    paymentsProducer: { send: vi.fn(async () => true) },
    emailsProducer: { send: vi.fn(async () => true) },
    logger: createTestLogger(),
    paymentWindowMs: 10 * 60 * 1000,
    refundWindowMs: 14 * 24 * 60 * 60 * 1000,
  });

beforeEach(async () => {
  await resetDatabase(database);
  await database.query(`
    INSERT INTO customers (id, name, email, delivery_country, order_currency)
    VALUES ('cust_001', 'Oliver Bennett', 'oliver@example.com', 'GB', 'GBP')
  `);
  // The stock left after the orders below took their units.
  await database.query(`
    INSERT INTO products (
      id, name, short_description, in_stock, allow_selling_when_out_of_stock,
      category, price_gbp_minor, price_eur_minor
    )
    VALUES
      ('prod_001', 'Oak Table', 'Solid oak.', 4, false, 'furniture', 500, 600),
      ('prod_008', 'Desk Lamp', 'LED.', 0, false, NULL, 500, 600)
  `);
});

afterAll(async () => {
  await database.close();
});

type OrderOptions = {
  status?: string;
  paymentStatus?: string;
  // When it expires, from now: '-1 minute' is a minute ago.
  expiresIn?: string;
  items?: [productId: string, quantity: number][];
  // A coupon the order used up.
  couponCode?: string;
};

// An order as placing it leaves it: its units taken out of stock (by the
// products' stock above) and its coupon used.
const order = async ({
  status = "pending",
  paymentStatus = "failed",
  expiresIn = "-1 minute",
  items = [["prod_008", 1]],
  couponCode,
}: OrderOptions = {}) => {
  const orderId = randomUUID();

  if (couponCode) {
    await database.query(
      `
        INSERT INTO discount_coupons (id, customer_id, code, discount_percentage)
        VALUES ($1, 'cust_001', $2, 10)
      `,
      [randomUUID(), couponCode],
    );
  }

  await database.query(
    `
      INSERT INTO orders (
        id, customer_id, delivery_country, currency, vat_rate, coupon_code,
        subtotal_minor, discount_minor, vat_minor, total_minor,
        status, payment_status, expires_at
      )
      VALUES (
        $1, 'cust_001', 'GB', 'GBP', 20, $2, 1000, 0, 200, 1200, $3, $4,
        now() + $5::interval
      )
    `,
    [orderId, couponCode ?? null, status, paymentStatus, expiresIn],
  );

  for (const [index, [productId, quantity]] of items.entries()) {
    await database.query(
      `
        INSERT INTO order_items (
          order_id, line_number, product_id, product_name, unit_price_minor,
          quantity, subtotal_minor, discount_minor, vat_minor, total_minor
        )
        VALUES ($1, $2, $3, 'Product', 500, $4, 500, 0, 100, 600)
      `,
      [orderId, index + 1, productId, quantity],
    );
  }

  if (couponCode) {
    await database.query(
      "UPDATE discount_coupons SET used_by_order_id = $2 WHERE code = $1",
      [couponCode, orderId],
    );
  }

  return orderId;
};

const orderRow = async (orderId: string) =>
  (
    await database.query<{ status: string; payment_status: string }>(
      "SELECT status, payment_status FROM orders WHERE id = $1",
      [orderId],
    )
  ).rows[0]!;

const stockOf = async (productId: string) =>
  (
    await database.query<{ in_stock: number }>(
      "SELECT in_stock FROM products WHERE id = $1",
      [productId],
    )
  ).rows[0]!.in_stock;

const couponUsedBy = async (code: string) =>
  (
    await database.query<{ used_by_order_id: string | null }>(
      "SELECT used_by_order_id FROM discount_coupons WHERE code = $1",
      [code],
    )
  ).rows[0]!.used_by_order_id;

describe("expireOverdueOrders", () => {
  it("abandons an unpaid order past its time, its payment expired", async () => {
    const orderId = await order();

    await expect(createService().expireOverdueOrders()).resolves.toBe(1);

    expect(await orderRow(orderId)).toEqual({
      status: "abandoned",
      payment_status: "expired",
    });
  });

  it("puts the order's units back in stock", async () => {
    await order({
      items: [
        ["prod_001", 2],
        ["prod_008", 3],
      ],
    });
    await order({ items: [["prod_001", 1]] });

    await createService().expireOverdueOrders();

    expect(await stockOf("prod_001")).toBe(4 + 2 + 1);
    expect(await stockOf("prod_008")).toBe(0 + 3);
  });

  it("frees the order's coupon for another order", async () => {
    await order({ couponCode: "WELCOME10" });

    await createService().expireOverdueOrders();

    expect(await couponUsedBy("WELCOME10")).toBeNull();
  });

  it("leaves an order that still has time", async () => {
    const orderId = await order({ expiresIn: "1 minute" });

    await expect(createService().expireOverdueOrders()).resolves.toBe(0);

    expect(await orderRow(orderId)).toEqual({
      status: "pending",
      payment_status: "failed",
    });
    expect(await stockOf("prod_008")).toBe(0);
  });

  it("leaves a paid order", async () => {
    const orderId = await order({
      status: "completed",
      paymentStatus: "paid",
    });

    await expect(createService().expireOverdueOrders()).resolves.toBe(0);

    expect((await orderRow(orderId)).status).toBe("completed");
  });

  it("expires an order whose payment was never asked for", async () => {
    const orderId = await order({ paymentStatus: "pending" });

    await createService().expireOverdueOrders();

    expect((await orderRow(orderId)).status).toBe("abandoned");
  });

  it("gives an order whose payment is processing 2 more minutes", async () => {
    const waiting = await order({
      paymentStatus: "processing",
      expiresIn: "-1 minute",
    });
    const tooLate = await order({
      paymentStatus: "processing",
      expiresIn: "-3 minutes",
    });

    await expect(createService().expireOverdueOrders()).resolves.toBe(1);

    expect((await orderRow(waiting)).status).toBe("pending");
    expect(await orderRow(tooLate)).toEqual({
      status: "abandoned",
      payment_status: "expired",
    });
  });

  it("expires each order once when two runs happen at once", async () => {
    const orderIds = await Promise.all(
      Array.from({ length: 20 }, () => order({ items: [["prod_001", 1]] })),
    );
    const service = createService();

    const counts = await Promise.all([
      service.expireOverdueOrders(),
      service.expireOverdueOrders(),
    ]);

    expect(counts[0] + counts[1]).toBe(20);
    expect(await stockOf("prod_001")).toBe(4 + 20);
    for (const orderId of orderIds) {
      expect((await orderRow(orderId)).status).toBe("abandoned");
    }
  });

  it("logs each order it expired", async () => {
    const logger = createTestLogger();
    const orderId = await order();

    await createOrdersService({
      ordersRepository: createPostgresOrdersRepository({ database }),
      paymentsProducer: { send: vi.fn(async () => true) },
      emailsProducer: { send: vi.fn(async () => true) },
      logger,
      paymentWindowMs: 10 * 60 * 1000,
      refundWindowMs: 14 * 24 * 60 * 60 * 1000,
    }).expireOverdueOrders();

    expect(logger.info).toHaveBeenCalledWith("Order expired", {
      orderId,
      customerId: "cust_001",
    });
  });
});

describe("counting abandoned orders", () => {
  const counts = async () =>
    (
      await database.query<{
        abandoned_orders_count: number;
        completed_orders_count: number;
      }>(
        `SELECT abandoned_orders_count, completed_orders_count
         FROM customers WHERE id = 'cust_001'`,
      )
    ).rows[0]!;

  it("adds each expired order to its customer's abandoned orders", async () => {
    await order();
    await order({ paymentStatus: "pending" });

    await createService().expireOverdueOrders();

    expect(await counts()).toEqual({
      abandoned_orders_count: 2,
      completed_orders_count: 0,
    });
  });

  it("counts only the orders that expired", async () => {
    await order({ expiresIn: "1 minute" });
    await order({ status: "completed", paymentStatus: "paid" });

    await createService().expireOverdueOrders();
    await createService().expireOverdueOrders();

    expect((await counts()).abandoned_orders_count).toBe(0);
  });

  it("counts each customer's own orders", async () => {
    await database.query(`
      INSERT INTO customers (id, name, email, delivery_country, order_currency)
      VALUES ('cust_002', 'Ava Murphy', 'ava@example.com', 'IE', 'EUR')
    `);
    await order();
    const other = await order();
    await database.query(
      "UPDATE orders SET customer_id = 'cust_002' WHERE id = $1",
      [other],
    );

    await createService().expireOverdueOrders();

    const { rows } = await database.query<{
      id: string;
      abandoned_orders_count: number;
    }>("SELECT id, abandoned_orders_count FROM customers ORDER BY id");
    expect(rows).toEqual([
      { id: "cust_001", abandoned_orders_count: 1 },
      { id: "cust_002", abandoned_orders_count: 1 },
    ]);
  });
});
