import { randomUUID } from "node:crypto";
import { Queue } from "bullmq";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../../app.js";
import { EMAILS_QUEUE } from "../../features/emails/emails.queue.js";
import { createSimulatedEmailSender } from "../../features/emails/simulatedEmailSender.js";
import type { EmailJob } from "../../features/emails/emails.types.js";
import { PAYMENTS_QUEUE } from "../../features/payments/payments.queue.js";
import type { PaymentJob } from "../../features/payments/payments.types.js";
import { createTestContainer } from "../helpers/createTestContainer.js";
import { resetDatabase } from "../helpers/resetDatabase.js";

const container = createTestContainer();
const app = createApp(container);
const { database } = container.infrastructure;

// No worker runs here: the jobs the API adds stay in the queue to be
// looked at.
const paymentsQueue = new Queue<PaymentJob>(PAYMENTS_QUEUE, {
  connection: { url: container.config.queue.url },
});

const queuedAttemptIds = async () =>
  (await paymentsQueue.getWaiting()).map((job) => job.data.attemptId);

const emailsQueue = new Queue<EmailJob>(EMAILS_QUEUE, {
  connection: { url: container.config.queue.url },
});

const queuedEmailIds = async () =>
  (await emailsQueue.getWaiting()).map((job) => job.data.emailId);

// The order's emails, as saved for the emails worker.
const emailsOf = async (orderId: string) =>
  (
    await database.query<{ id: string; type: string; status: string }>(
      "SELECT id, type, status FROM email_notifications WHERE order_id = $1",
      [orderId],
    )
  ).rows;

const OLIVER = "oliver.bennett@example.com"; // GB, pays GBP
const SEAN = "sean.obrien@example.com"; // IE, pays GBP

const seed = async () => {
  await database.query(`
    INSERT INTO customers (id, name, email, delivery_country, order_currency)
    VALUES
      ('cust_001', 'Oliver Bennett', '${OLIVER}', 'GB', 'GBP'),
      ('cust_002', 'Aoife Murphy', 'aoife.murphy@example.com', 'IE', 'EUR'),
      ('cust_004', 'Sean O''Brien', '${SEAN}', 'IE', 'GBP')
  `);

  await database.query(`
    INSERT INTO discount_coupons (
      id, customer_id, code, expired, discount_percentage, category
    )
    VALUES
      ('${randomUUID()}', 'cust_001', 'WELCOME10', false, 10, NULL),
      ('${randomUUID()}', 'cust_001', 'SUMMER20', true, 20, NULL),
      ('${randomUUID()}', 'cust_002', 'TECH25', false, 25, 'electronics')
  `);

  await database.query(`
    INSERT INTO products (
      id, name, short_description, in_stock, allow_selling_when_out_of_stock,
      category, price_gbp_minor, price_eur_minor
    )
    VALUES
      ('prod_001', 'Oak Dining Table', 'Seats six.', 4, false, 'furniture', 49900, 57900),
      ('prod_003', 'Three-Seater Sofa', 'Made to order.', 0, true, 'furniture', 89900, 104900),
      ('prod_006', '27-inch 4K Monitor', 'IPS.', 2, false, 'electronics', 32900, 37900),
      ('prod_008', 'Desk Lamp', 'LED.', 30, false, NULL, 2999, 3499),
      ('prod_010', 'Bluetooth Speaker', 'Waterproof.', 8, false, 'electronics', NULL, 6999)
  `);
};

type Item = { productId: string; quantity: number };

const body = (
  items: Item[] = [{ productId: "prod_008", quantity: 1 }],
  extra: Record<string, unknown> = {},
) => ({ email: OLIVER, items, ...extra });

const quote = (payload: object) =>
  request(app).post("/api/v1/orders/quote").send(payload);

const place = (payload: object, idempotencyKey?: string) => {
  const call = request(app).post("/api/v1/orders").send(payload);
  return idempotencyKey ? call.set("Idempotency-Key", idempotencyKey) : call;
};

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

const completedOrdersOf = async (customerId: string) =>
  (
    await database.query<{ completed_orders_count: number }>(
      "SELECT completed_orders_count FROM customers WHERE id = $1",
      [customerId],
    )
  ).rows[0]!.completed_orders_count;

const orderCount = async () =>
  (await database.query<{ count: number }>("SELECT count(*)::int FROM orders"))
    .rows[0]!.count;

describe("Orders API", () => {
  beforeAll(async () => {
    await container.infrastructure.redis.connect();
  });

  beforeEach(async () => {
    await resetDatabase(database);
    await paymentsQueue.obliterate({ force: true });
    await emailsQueue.obliterate({ force: true });
    await seed();
  });

  afterAll(async () => {
    await paymentsQueue.obliterate({ force: true });
    await paymentsQueue.close();
    await emailsQueue.obliterate({ force: true });
    await emailsQueue.close();
    await container.features.payments.close();
    await container.features.emails.close();
    await database.close();
    await container.infrastructure.redis.close();
  });

  describe("POST /orders/customer", () => {
    const findCustomer = (payload: object) =>
      request(app).post("/api/v1/orders/customer").send(payload);

    it("finds the customer by email, whatever its case, with their coupons", async () => {
      const response = await findCustomer({
        email: " Oliver.Bennett@Example.com ",
      });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        email: OLIVER,
        deliveryCountry: "GB",
        currency: "GBP",
        coupons: [
          { code: "SUMMER20", discountPercentage: 20, category: null },
          { code: "WELCOME10", discountPercentage: 10, category: null },
        ],
      });
    });

    it("lists no coupons for a customer who has none", async () => {
      const response = await findCustomer({ email: SEAN });

      expect(response.status).toBe(200);
      expect(response.body.coupons).toEqual([]);
    });

    it("answers 404 for an email no customer has", async () => {
      const response = await findCustomer({ email: "nobody@example.com" });

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("CUSTOMER_NOT_FOUND");
    });

    it("answers 400 for something that isn't an email", async () => {
      const response = await findCustomer({ email: "oliver" });

      expect(response.status).toBe(400);
    });
  });

  describe("POST /orders/quote", () => {
    it("prices the order for the customer's country and currency", async () => {
      const response = await quote({
        email: "  Sean.OBrien@Example.com ",
        items: [{ productId: "prod_008", quantity: 2 }],
      });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        customer: { email: SEAN, deliveryCountry: "IE" },
        currency: "GBP",
        vatRate: 23,
        coupon: null,
        items: [
          {
            productId: "prod_008",
            name: "Desk Lamp",
            category: null,
            unitPriceMinor: 2999,
            quantity: 2,
            subtotalMinor: 5998,
            discountMinor: 0,
            vatMinor: 1380,
            totalMinor: 7378,
          },
        ],
        subtotalMinor: 5998,
        discountMinor: 0,
        vatMinor: 1380,
        totalMinor: 7378,
      });
    });

    it("applies the customer's coupon, whatever the case of the code", async () => {
      const response = await quote(
        body([{ productId: "prod_001", quantity: 1 }], {
          couponCode: "welcome10",
        }),
      );

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        coupon: { code: "WELCOME10", discountPercentage: 10, category: null },
        subtotalMinor: 49900,
        discountMinor: 4990,
        vatMinor: 8982,
        totalMinor: 53892,
      });
    });

    it("doesn't place anything or touch the stock", async () => {
      await quote(body([{ productId: "prod_006", quantity: 2 }]));

      expect(await orderCount()).toBe(0);
      expect(await stockOf("prod_006")).toBe(2);
    });

    it("answers 404 for an email no customer has", async () => {
      const response = await quote({ ...body(), email: "nobody@example.com" });

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("CUSTOMER_NOT_FOUND");
    });

    it("doesn't accept another customer's coupon", async () => {
      const response = await quote(
        body([{ productId: "prod_006", quantity: 1 }], {
          couponCode: "TECH25",
        }),
      );

      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe("COUPON_NOT_FOUND");
    });

    it("rejects an expired coupon", async () => {
      const response = await quote(body(undefined, { couponCode: "SUMMER20" }));

      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe("COUPON_EXPIRED");
    });

    it("names the products the customer's currency can't pay for", async () => {
      const response = await quote(
        body([{ productId: "prod_010", quantity: 1 }]),
      );

      expect(response.status).toBe(422);
      expect(response.body.error).toMatchObject({
        code: "PRODUCT_NOT_SOLD_IN_CURRENCY",
        details: { productIds: ["prod_010"], currency: "GBP" },
      });
    });

    it.each([
      ["no items", { email: OLIVER, items: [] }],
      ["a bad email", { ...body(), email: "not-an-email" }],
      ["a quantity of 0", body([{ productId: "prod_008", quantity: 0 }])],
      [
        "more than 99 of a product",
        body([{ productId: "prod_008", quantity: 100 }]),
      ],
      [
        "the same product twice",
        body([
          { productId: "prod_008", quantity: 1 },
          { productId: "prod_008", quantity: 2 },
        ]),
      ],
      ["unknown fields", { ...body(), discount: 50 }],
    ])("answers 400 for %s", async (_label, payload) => {
      const response = await quote(payload);

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("POST /orders", () => {
    it("places the order, takes the stock and uses up the coupon", async () => {
      const before = Date.now();
      const response = await place(
        body(
          [
            { productId: "prod_001", quantity: 2 },
            { productId: "prod_008", quantity: 1 },
          ],
          { couponCode: "WELCOME10" },
        ),
      );

      expect(response.status).toBe(201);
      expect(response.headers.location).toBe(
        `/api/v1/orders/${response.body.id}`,
      );
      expect(response.body).toMatchObject({
        status: "pending",
        paymentStatus: "processing",
        currency: "GBP",
        coupon: { code: "WELCOME10" },
        totalMinor: 111023, // 107784 for the tables + 3239 for the lamp
      });

      // Waits 10 minutes for payment.
      const waitMs =
        Date.parse(response.body.expiresAt) -
        Date.parse(response.body.createdAt);
      expect(waitMs).toBe(10 * 60 * 1000);
      expect(Date.parse(response.body.createdAt)).toBeGreaterThanOrEqual(
        before - 1000,
      );

      expect(await stockOf("prod_001")).toBe(2);
      expect(await stockOf("prod_008")).toBe(29);
      expect(await couponUsedBy("WELCOME10")).toBe(response.body.id);
    });

    it("asks for the total to be charged, and queues the charge", async () => {
      const response = await place(body());

      expect(response.status).toBe(201);
      expect(response.body.payments).toEqual([
        {
          id: expect.any(String),
          kind: "charge",
          status: "requested",
          amountMinor: response.body.totalMinor,
          failureReason: null,
          createdAt: response.body.createdAt,
          completedAt: null,
        },
      ]);
      expect(await queuedAttemptIds()).toEqual([response.body.payments[0].id]);
    });

    it("pays at once for an order a coupon makes free", async () => {
      await database.query(`
        INSERT INTO discount_coupons (
          id, customer_id, code, expired, discount_percentage, category
        )
        VALUES ('${randomUUID()}', 'cust_001', 'FREE100', false, 100, NULL)
      `);

      const response = await place(body(undefined, { couponCode: "FREE100" }));

      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({
        totalMinor: 0,
        status: "completed",
        paymentStatus: "paid",
        payments: [],
        confirmationEmail: { status: "pending", sentAt: null },
      });
      expect(await queuedAttemptIds()).toEqual([]);
      expect(await completedOrdersOf("cust_001")).toBe(1);

      const emails = await emailsOf(response.body.id);
      expect(emails).toEqual([
        {
          id: expect.any(String),
          type: "order_confirmation",
          status: "pending",
        },
      ]);
      expect(await queuedEmailIds()).toEqual([emails[0]!.id]);
    });

    it("doesn't count an order as completed, or confirm it, before it is paid", async () => {
      const response = await place(body());

      expect(response.body.confirmationEmail).toBeNull();
      expect(await completedOrdersOf("cust_001")).toBe(0);
      expect(await emailsOf(response.body.id)).toEqual([]);
      expect(await queuedEmailIds()).toEqual([]);
    });

    it("reads back the same order, items in the order given", async () => {
      // The email and the coupon's terms are read from their own tables.
      const placed = await place(
        body(
          [
            { productId: "prod_008", quantity: 1 },
            { productId: "prod_001", quantity: 1 },
          ],
          { couponCode: "welcome10" },
        ),
      );

      const response = await request(app).get(
        `/api/v1/orders/${placed.body.id}`,
      );

      expect(response.status).toBe(200);
      expect(response.body).toEqual(placed.body);
      expect(response.body.customer.email).toBe(OLIVER);
      expect(response.body.coupon).toEqual({
        code: "WELCOME10",
        discountPercentage: 10,
        category: null,
      });
      const items = response.body.items as Item[];
      expect(items.map((item) => item.productId)).toEqual([
        "prod_008",
        "prod_001",
      ]);
    });

    it("uses a coupon only once", async () => {
      const first = await place(body(undefined, { couponCode: "WELCOME10" }));
      const second = await place(body(undefined, { couponCode: "WELCOME10" }));

      expect(first.status).toBe(201);
      expect(second.status).toBe(409);
      expect(second.body.error.code).toBe("COUPON_ALREADY_USED");
    });

    it("places nothing when the stock is short", async () => {
      const response = await place(
        body([
          { productId: "prod_008", quantity: 1 },
          { productId: "prod_006", quantity: 3 },
        ]),
      );

      expect(response.status).toBe(409);
      expect(response.body.error).toMatchObject({
        code: "INSUFFICIENT_STOCK",
        details: { products: [{ productId: "prod_006", available: 2 }] },
      });
      expect(await orderCount()).toBe(0);
      expect(await stockOf("prod_008")).toBe(30);
    });

    it("sells a made-to-order product below zero stock", async () => {
      const response = await place(
        body([{ productId: "prod_003", quantity: 3 }]),
      );

      expect(response.status).toBe(201);
      expect(await stockOf("prod_003")).toBe(-3);
    });

    it("lets only one of two orders take the last units", async () => {
      const lastTwo = body([{ productId: "prod_006", quantity: 2 }]);

      const responses = await Promise.all([
        place(lastTwo),
        place({ ...lastTwo, email: SEAN }),
      ]);

      expect(responses.map((response) => response.status).sort()).toEqual([
        201, 409,
      ]);
      expect(await stockOf("prod_006")).toBe(0);
      expect(await orderCount()).toBe(1);
    });

    it("returns the first order when an attempt is repeated", async () => {
      const key = randomUUID();

      const first = await place(body(), key);
      const again = await place(body(), key);

      expect(first.status).toBe(201);
      expect(again.status).toBe(200);
      expect(again.headers["idempotent-replayed"]).toBe("true");
      expect(again.body).toEqual(first.body);
      expect(await orderCount()).toBe(1);
      expect(await stockOf("prod_008")).toBe(29);
      expect(await queuedAttemptIds()).toHaveLength(1);
    });

    it("places one order when the same attempt arrives twice at once", async () => {
      const key = randomUUID();

      const responses = await Promise.all([
        place(body(), key),
        place(body(), key),
      ]);

      expect(responses.map((response) => response.status).sort()).toEqual([
        200, 201,
      ]);
      expect(responses[0].body.id).toBe(responses[1].body.id);
      expect(await orderCount()).toBe(1);
      expect(await stockOf("prod_008")).toBe(29);
    });

    it("rejects an idempotency key that isn't a UUID", async () => {
      const response = await place(body(), "abc");

      expect(response.status).toBe(400);
    });
  });

  describe("GET /orders", () => {
    const list = (query: Record<string, string | number> = {}) =>
      request(app).get("/api/v1/orders").query(query);

    const idsOf = (response: request.Response) =>
      (response.body.items as { id: string }[]).map((item) => item.id);

    /** Places an order and dates it `minutesAgo` before now. */
    const placeAt = async (
      minutesAgo: number,
      payload: object = body(),
    ): Promise<string> => {
      const response = await place(payload);
      expect(response.status).toBe(201);
      const id = response.body.id as string;
      await database.query(
        `UPDATE orders
         SET created_at = now() - make_interval(mins => $2)
         WHERE id = $1`,
        [id, minutesAgo],
      );
      return id;
    };

    it("needs no login", async () => {
      const response = await request(app).get("/api/v1/orders");

      expect(response.status).toBe(200);
    });

    it("lists the orders newest first, with what the list shows", async () => {
      const older = await placeAt(5);
      const newer = await placeAt(
        1,
        body(
          [
            { productId: "prod_001", quantity: 1 },
            { productId: "prod_008", quantity: 2 },
          ],
          { couponCode: "WELCOME10" },
        ),
      );

      const response = await list();

      expect(response.status).toBe(200);
      expect(response.body.pagination).toEqual({
        page: 1,
        pageSize: 20,
        totalItems: 2,
        totalPages: 1,
      });
      expect(idsOf(response)).toEqual([newer, older]);
      expect(response.body.items[0]).toEqual({
        id: newer,
        customer: { email: OLIVER },
        currency: "GBP",
        couponCode: "WELCOME10",
        itemCount: 3,
        discountMinor: 5590,
        totalMinor: 60370,
        status: "pending",
        paymentStatus: "processing",
        expiresAt: expect.any(String),
        createdAt: expect.any(String),
      });
      expect(response.body.items[1]).toMatchObject({
        couponCode: null,
        itemCount: 1,
        discountMinor: 0,
      });
    });

    it("pages through the orders", async () => {
      const ids = [];
      for (let minutesAgo = 1; minutesAgo <= 3; minutesAgo += 1) {
        ids.push(await placeAt(minutesAgo));
      }

      const response = await list({ page: 2, pageSize: 2 });

      expect(idsOf(response)).toEqual([ids[2]]);
      expect(response.body.pagination).toEqual({
        page: 2,
        pageSize: 2,
        totalItems: 3,
        totalPages: 2,
      });
    });

    it("finds the orders of customers whose email has the text, any case", async () => {
      await placeAt(2);
      const seans = await placeAt(1, { ...body(), email: SEAN });

      const response = await list({ customer: "OBRIEN" });

      expect(idsOf(response)).toEqual([seans]);
      expect(response.body.pagination.totalItems).toBe(1);
    });

    it("matches % and _ in the text literally", async () => {
      await placeAt(1);

      const response = await list({ customer: "%" });

      expect(response.body.items).toEqual([]);
    });

    it("filters by order status and by payment status", async () => {
      const paid = await placeAt(3);
      const failed = await placeAt(2);
      await placeAt(1);
      await database.query(
        `UPDATE orders SET status = 'completed', payment_status = 'paid'
         WHERE id = $1`,
        [paid],
      );
      await database.query(
        "UPDATE orders SET payment_status = 'failed' WHERE id = $1",
        [failed],
      );

      expect(idsOf(await list({ status: "completed" }))).toEqual([paid]);
      expect(idsOf(await list({ paymentStatus: "paid" }))).toEqual([paid]);
      expect(idsOf(await list({ paymentStatus: "failed" }))).toEqual([failed]);
      expect(
        (await list({ status: "pending" })).body.pagination.totalItems,
      ).toBe(2);
    });

    it("rejects an unknown status", async () => {
      expect((await list({ status: "lost" })).status).toBe(400);
      expect((await list({ paymentStatus: "lost" })).status).toBe(400);
    });
  });

  describe("GET /orders/:orderId", () => {
    it("answers 404 for an unknown order", async () => {
      const response = await request(app).get(`/api/v1/orders/${randomUUID()}`);

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("ORDER_NOT_FOUND");
    });

    it("answers 400 for an id that isn't a UUID", async () => {
      const response = await request(app).get("/api/v1/orders/abc");

      expect(response.status).toBe(400);
    });

    it("shows the confirmation email's status, and when it was sent", async () => {
      await database.query(`
        INSERT INTO discount_coupons (
          id, customer_id, code, expired, discount_percentage, category
        )
        VALUES ('${randomUUID()}', 'cust_001', 'FREE100', false, 100, NULL)
      `);
      const placed = await place(body(undefined, { couponCode: "FREE100" }));
      const sentAt = new Date("2026-12-10T15:30:00Z");
      await database.query(
        `
          UPDATE email_notifications
          SET status = 'sent', sent_at = $2
          WHERE order_id = $1
        `,
        [placed.body.id, sentAt],
      );

      const response = await request(app).get(
        `/api/v1/orders/${placed.body.id}`,
      );

      expect(response.body.confirmationEmail).toEqual({
        status: "sent",
        sentAt: sentAt.toISOString(),
      });
    });
  });

  describe("GET /orders/:orderId/confirmation-email", () => {
    const confirmationOf = (orderId: string) =>
      request(app).get(`/api/v1/orders/${orderId}/confirmation-email`);

    // An order a coupon makes free: paid at once, its email pending.
    const placePaidOrder = async () => {
      await database.query(`
        INSERT INTO discount_coupons (
          id, customer_id, code, expired, discount_percentage, category
        )
        VALUES ('${randomUUID()}', 'cust_001', 'FREE100', false, 100, NULL)
      `);
      const placed = await place(body(undefined, { couponCode: "FREE100" }));
      return placed.body as { id: string };
    };

    // What the emails worker does: the simulated server gets the email,
    // and its row is marked sent.
    const sendConfirmation = async (orderId: string, sentAt: Date) => {
      const { rows } = await database.query<{ id: string }>(
        "SELECT id FROM email_notifications WHERE order_id = $1",
        [orderId],
      );
      const emailId = rows[0]!.id;
      await createSimulatedEmailSender({
        storage: container.infrastructure.storage,
        from: "orders@example.com",
        failureRate: 0,
        sleep: async () => {},
      }).send({
        id: emailId,
        to: OLIVER,
        subject: "Order confirmed",
        text: "Thank you for your order.\nTotal paid: £0.00",
      });
      await database.query(
        `
          UPDATE email_notifications
          SET status = 'sent', sent_at = $2
          WHERE id = $1
        `,
        [emailId, sentAt],
      );
      return emailId;
    };

    it("shows the email as the customer received it", async () => {
      const order = await placePaidOrder();
      const sentAt = new Date("2026-12-10T15:30:00Z");
      const emailId = await sendConfirmation(order.id, sentAt);

      const response = await confirmationOf(order.id);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        id: emailId,
        from: "orders@example.com",
        to: OLIVER,
        subject: "Order confirmed",
        sentAt: sentAt.toISOString(),
        text: "Thank you for your order.\nTotal paid: £0.00",
      });
    });

    it("answers 404 while the email is on its way", async () => {
      const order = await placePaidOrder();

      const response = await confirmationOf(order.id);

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("EMAIL_NOT_SENT");
    });

    it("answers 404 for an order not paid yet", async () => {
      const placed = await place(body());

      const response = await confirmationOf(placed.body.id);

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("EMAIL_NOT_SENT");
    });

    it("answers 404 for an unknown order", async () => {
      const response = await confirmationOf(randomUUID());

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("ORDER_NOT_FOUND");
    });

    it("answers 400 for an id that isn't a UUID", async () => {
      expect((await confirmationOf("abc")).status).toBe(400);
    });
  });

  describe("POST /orders/:orderId/payments", () => {
    const retry = (orderId: string) =>
      request(app).post(`/api/v1/orders/${orderId}/payments`);

    // Places an order and has its charge declined, as the worker would.
    const placeDeclined = async (): Promise<string> => {
      const placed = await place(body());
      const orderId = placed.body.id as string;
      await database.query(
        `UPDATE payment_attempts
         SET status = 'failed', failure_reason = 'Card declined',
           completed_at = now()
         WHERE order_id = $1`,
        [orderId],
      );
      await database.query(
        "UPDATE orders SET payment_status = 'failed' WHERE id = $1",
        [orderId],
      );
      await paymentsQueue.obliterate({ force: true });
      return orderId;
    };

    it("asks for another charge of a declined order, and queues it", async () => {
      const orderId = await placeDeclined();

      const response = await retry(orderId);

      expect(response.status).toBe(202);
      expect(response.headers.location).toBe(`/api/v1/orders/${orderId}`);
      expect(response.body).toMatchObject({
        id: orderId,
        status: "pending",
        paymentStatus: "processing",
      });
      const payments = response.body.payments as {
        id: string;
        status: string;
        failureReason: string | null;
        amountMinor: number;
      }[];
      expect(payments).toMatchObject([
        { status: "failed", failureReason: "Card declined" },
        { status: "requested", failureReason: null, amountMinor: 3599 },
      ]);
      expect(await queuedAttemptIds()).toEqual([payments[1]!.id]);
    });

    it("answers 409 while a payment is in progress", async () => {
      const placed = await place(body());

      const response = await retry(placed.body.id);

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe("PAYMENT_IN_PROGRESS");
    });

    it("lets one of two retries at once through", async () => {
      const orderId = await placeDeclined();

      const responses = await Promise.all([retry(orderId), retry(orderId)]);

      expect(responses.map((response) => response.status).sort()).toEqual([
        202, 409,
      ]);
      expect(await queuedAttemptIds()).toHaveLength(1);
    });

    it("answers 409 for an order already paid", async () => {
      const orderId = await placeDeclined();
      await database.query(
        `UPDATE orders SET status = 'completed', payment_status = 'paid'
         WHERE id = $1`,
        [orderId],
      );

      const response = await retry(orderId);

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe("ORDER_ALREADY_PAID");
    });

    it("answers 409 for an expired order", async () => {
      const orderId = await placeDeclined();
      await database.query(
        `UPDATE orders SET status = 'abandoned', payment_status = 'expired'
         WHERE id = $1`,
        [orderId],
      );

      const response = await retry(orderId);

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe("ORDER_EXPIRED");
    });

    it("answers 409 once the order's time is up, before the expiry job runs", async () => {
      const orderId = await placeDeclined();
      await database.query(
        "UPDATE orders SET expires_at = now() - interval '1 second' WHERE id = $1",
        [orderId],
      );

      const response = await retry(orderId);

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe("ORDER_EXPIRED");
      expect(await queuedAttemptIds()).toEqual([]);
    });

    it("answers 404 for an unknown order", async () => {
      const response = await retry(randomUUID());

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("ORDER_NOT_FOUND");
    });
  });

  describe("POST /orders/:orderId/refunds", () => {
    const refund = (orderId: string) =>
      request(app).post(`/api/v1/orders/${orderId}/refunds`);

    // Places an order and has it paid `paidAgo` ago, as the worker would.
    const placePaid = async (paidAgo = "1 hour"): Promise<string> => {
      const placed = await place(body());
      const orderId = placed.body.id as string;
      await database.query(
        `UPDATE payment_attempts
         SET status = 'succeeded', provider_reference = 'ch_123',
           completed_at = now() - $2::interval
         WHERE order_id = $1`,
        [orderId, paidAgo],
      );
      await database.query(
        `UPDATE orders SET status = 'completed', payment_status = 'paid'
         WHERE id = $1`,
        [orderId],
      );
      await paymentsQueue.obliterate({ force: true });
      return orderId;
    };

    it("asks for the whole charge back, and queues the refund", async () => {
      const orderId = await placePaid();

      const response = await refund(orderId);

      expect(response.status).toBe(202);
      expect(response.headers.location).toBe(`/api/v1/orders/${orderId}`);
      expect(response.body).toMatchObject({
        id: orderId,
        status: "completed",
        paymentStatus: "refund_pending",
        refundableUntil: null,
      });
      const payments = response.body.payments as {
        id: string;
        kind: string;
        status: string;
        amountMinor: number;
      }[];
      expect(payments).toMatchObject([
        { kind: "charge", status: "succeeded", amountMinor: 3599 },
        { kind: "refund", status: "requested", amountMinor: 3599 },
      ]);
      expect(await queuedAttemptIds()).toEqual([payments[1]!.id]);
    });

    it("tells until when a paid order may be refunded: 14 days after paying", async () => {
      const orderId = await placePaid();
      const { rows } = await database.query<{ completed_at: Date }>(
        "SELECT completed_at FROM payment_attempts WHERE order_id = $1",
        [orderId],
      );

      const response = await request(app).get(`/api/v1/orders/${orderId}`);

      expect(Date.parse(response.body.refundableUntil)).toBe(
        rows[0]!.completed_at.getTime() + 14 * 24 * 60 * 60 * 1000,
      );
    });

    it("answers 409 once the 14 days are over", async () => {
      const orderId = await placePaid("15 days");

      const response = await refund(orderId);

      expect(response.status).toBe(409);
      expect(response.body.error).toMatchObject({
        code: "REFUND_WINDOW_CLOSED",
        details: { refundableUntil: expect.any(String) },
      });
      expect(await queuedAttemptIds()).toEqual([]);
    });

    it("answers 409 for an order not paid", async () => {
      const placed = await place(body());

      const response = await refund(placed.body.id);

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe("ORDER_NOT_PAID");
    });

    it("answers 409 for an order a coupon made free", async () => {
      await database.query(`
        INSERT INTO discount_coupons (id, customer_id, code, expired, discount_percentage, category)
        VALUES ('${randomUUID()}', 'cust_001', 'FREE100', false, 100, NULL)
      `);
      const placed = await place(body(undefined, { couponCode: "FREE100" }));

      const response = await refund(placed.body.id);

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe("NOTHING_TO_REFUND");
    });

    it("refunds once when asked twice at once", async () => {
      const orderId = await placePaid();

      const responses = await Promise.all([refund(orderId), refund(orderId)]);

      expect(responses.map((response) => response.status).sort()).toEqual([
        202, 409,
      ]);
      expect(
        responses.find((response) => response.status === 409)!.body.error.code,
      ).toBe("REFUND_IN_PROGRESS");
      expect(await queuedAttemptIds()).toHaveLength(1);
    });

    it("answers 409 for an order already refunded", async () => {
      const orderId = await placePaid();
      await database.query(
        "UPDATE orders SET payment_status = 'refunded' WHERE id = $1",
        [orderId],
      );

      const response = await refund(orderId);

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe("ORDER_ALREADY_REFUNDED");
    });

    it("answers 404 for an unknown order", async () => {
      const response = await refund(randomUUID());

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("ORDER_NOT_FOUND");
    });
  });

  describe("GET /orders/:orderId/refund-email", () => {
    const refundEmailOf = (orderId: string) =>
      request(app).get(`/api/v1/orders/${orderId}/refund-email`);

    // A refunded order with its refund email sent, as the workers leave it.
    const refundedOrder = async (sentAt: Date | null) => {
      const placed = await place(body());
      const orderId = placed.body.id as string;
      const emailId = randomUUID();
      await database.query(
        `UPDATE orders SET status = 'completed', payment_status = 'refunded'
         WHERE id = $1`,
        [orderId],
      );
      await database.query(
        `INSERT INTO email_notifications (id, order_id, type, status, sent_at)
         VALUES ($1, $2, 'refund_confirmation', $3, $4)`,
        [emailId, orderId, sentAt ? "sent" : "pending", sentAt],
      );
      if (sentAt) {
        await createSimulatedEmailSender({
          storage: container.infrastructure.storage,
          from: "orders@example.com",
          failureRate: 0,
          sleep: async () => {},
        }).send({
          id: emailId,
          to: OLIVER,
          subject: "Order refunded",
          text: "We have refunded £35.99.",
        });
      }
      return { orderId, emailId };
    };

    it("shows the refund email on the order", async () => {
      const { orderId } = await refundedOrder(null);

      const response = await request(app).get(`/api/v1/orders/${orderId}`);

      expect(response.body.refundEmail).toEqual({
        status: "pending",
        sentAt: null,
      });
    });

    it("has no refund email for an order not refunded", async () => {
      const placed = await place(body());

      expect(placed.body.refundEmail).toBeNull();
      expect((await refundEmailOf(placed.body.id)).body.error.code).toBe(
        "EMAIL_NOT_SENT",
      );
    });

    it("shows the email as the customer received it", async () => {
      const sentAt = new Date("2026-12-11T09:00:00Z");
      const { orderId, emailId } = await refundedOrder(sentAt);

      const response = await refundEmailOf(orderId);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        id: emailId,
        from: "orders@example.com",
        to: OLIVER,
        subject: "Order refunded",
        sentAt: sentAt.toISOString(),
        text: "We have refunded £35.99.",
      });
    });

    it("answers 404 until it is sent", async () => {
      const { orderId } = await refundedOrder(null);

      const response = await refundEmailOf(orderId);

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("EMAIL_NOT_SENT");
    });
  });
});
