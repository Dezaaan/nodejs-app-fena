import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase } from "../helpers/createTestDatabase.js";
import { resetDatabase } from "../helpers/resetDatabase.js";

// The rules the database itself keeps for order statuses, payment attempts
// and emails, so no bug in a worker or a job run twice can break them.

const database = createTestDatabase();

afterAll(() => database.close());

beforeEach(async () => {
  await resetDatabase(database);
  await database.query(`
    INSERT INTO customers (id, name, email, delivery_country, order_currency)
    VALUES ('cust_001', 'Oliver Bennett', 'oliver@example.com', 'GB', 'GBP')
  `);
});

const insertOrder = async (status = "pending", paymentStatus = "pending") => {
  const id = randomUUID();
  await database.query(
    `
      INSERT INTO orders (
        id, customer_id, delivery_country, currency, vat_rate,
        subtotal_minor, discount_minor, vat_minor, total_minor,
        status, payment_status, expires_at
      )
      VALUES (
        $1, 'cust_001', 'GB', 'GBP', 20, 1000, 0, 200, 1200, $2, $3,
        now() + interval '10 minutes'
      )
    `,
    [id, status, paymentStatus],
  );
  return id;
};

type Attempt = {
  kind?: "charge" | "refund";
  status?: string;
  providerReference?: string | null;
  failureReason?: string | null;
  completed?: boolean;
  dead?: boolean;
};

const insertAttempt = (
  orderId: string,
  {
    kind = "charge",
    status = "requested",
    providerReference = null,
    failureReason = null,
    completed = false,
    dead = false,
  }: Attempt = {},
) =>
  database.query(
    `
      INSERT INTO payment_attempts (
        id, order_id, kind, status, amount_minor, provider_reference,
        failure_reason, completed_at, dead_at
      )
      VALUES (
        $1, $2, $3, $4, 1200, $5, $6,
        CASE WHEN $7 THEN now() END, CASE WHEN $8 THEN now() END
      )
    `,
    [
      randomUUID(),
      orderId,
      kind,
      status,
      providerReference,
      failureReason,
      completed,
      dead,
    ],
  );

const succeeded = (kind: "charge" | "refund" = "charge"): Attempt => ({
  kind,
  status: "succeeded",
  providerReference: `sim_${randomUUID()}`,
  completed: true,
});

const declined = (kind: "charge" | "refund" = "charge"): Attempt => ({
  kind,
  status: "failed",
  failureReason: "Card declined",
  completed: true,
});

const insertEmail = (
  orderId: string,
  { status = "pending", sent = false, dead = false } = {},
) =>
  database.query(
    `
      INSERT INTO email_notifications (
        id, order_id, type, status, sent_at, dead_at
      )
      VALUES (
        $1, $2, 'order_confirmation', $3,
        CASE WHEN $4 THEN now() END, CASE WHEN $5 THEN now() END
      )
    `,
    [randomUUID(), orderId, status, sent, dead],
  );

const breaks = (constraint: string) => ({ constraint });

describe("orders", () => {
  it.each([
    ["pending", "pending"],
    ["pending", "processing"],
    ["pending", "failed"],
    ["completed", "paid"],
    ["completed", "refund_pending"],
    ["completed", "refunded"],
    ["abandoned", "expired"],
    // A charge that went through after the order expired is given back.
    ["abandoned", "refunded"],
  ])("accepts a %s order with payment %s", async (status, paymentStatus) => {
    await expect(insertOrder(status, paymentStatus)).resolves.toBeTruthy();
  });

  it.each([
    ["pending", "paid"],
    ["completed", "failed"],
    ["abandoned", "paid"],
    ["abandoned", "processing"],
  ])("rejects a %s order with payment %s", async (status, paymentStatus) => {
    await expect(insertOrder(status, paymentStatus)).rejects.toMatchObject(
      breaks("orders_status_matches_payment_check"),
    );
  });
});

describe("payment_attempts", () => {
  it("allows one open attempt per order", async () => {
    const orderId = await insertOrder("pending", "processing");
    await insertAttempt(orderId);

    await expect(insertAttempt(orderId)).rejects.toMatchObject(
      breaks("payment_attempts_one_open_per_order_index"),
    );
  });

  it("counts a dead attempt as open, since the provider may have charged", async () => {
    const orderId = await insertOrder("pending", "processing");
    await insertAttempt(orderId, { status: "dead", dead: true });

    await expect(insertAttempt(orderId)).rejects.toMatchObject(
      breaks("payment_attempts_one_open_per_order_index"),
    );
  });

  it("allows another attempt once the provider declined the last one", async () => {
    const orderId = await insertOrder("pending", "failed");
    await insertAttempt(orderId, declined());

    await expect(insertAttempt(orderId)).resolves.toBeTruthy();
  });

  it("charges an order once", async () => {
    const orderId = await insertOrder("completed", "paid");
    await insertAttempt(orderId, succeeded());

    await expect(insertAttempt(orderId, succeeded())).rejects.toMatchObject(
      breaks("payment_attempts_one_charge_per_order_index"),
    );
  });

  it("refunds an order once, unless the refund was declined", async () => {
    const declinedOrder = await insertOrder("completed", "paid");
    await insertAttempt(declinedOrder, succeeded());
    await insertAttempt(declinedOrder, declined("refund"));
    await expect(
      insertAttempt(declinedOrder, succeeded("refund")),
    ).resolves.toBeTruthy();

    const refunded = await insertOrder("completed", "refunded");
    await insertAttempt(refunded, succeeded());
    await insertAttempt(refunded, succeeded("refund"));
    await expect(
      insertAttempt(refunded, { kind: "refund", status: "requested" }),
    ).rejects.toMatchObject(
      breaks("payment_attempts_one_refund_per_order_index"),
    );
  });

  it.each<[string, Attempt, string]>([
    [
      "a charge that went through names the provider's reference",
      { status: "succeeded", completed: true },
      "payment_attempts_succeeded_check",
    ],
    [
      "a decline says why",
      { status: "failed", completed: true },
      "payment_attempts_failed_check",
    ],
    [
      "only a decline says why",
      { status: "requested", failureReason: "Card declined" },
      "payment_attempts_failed_check",
    ],
    [
      "an answer has the time it came",
      { ...succeeded(), completed: false },
      "payment_attempts_completed_check",
    ],
    [
      "a dead attempt has the time it died",
      { status: "dead" },
      "payment_attempts_dead_check",
    ],
  ])("requires that %s", async (_rule, attempt, constraint) => {
    const orderId = await insertOrder();

    await expect(insertAttempt(orderId, attempt)).rejects.toMatchObject(
      breaks(constraint),
    );
  });
});

describe("email_notifications", () => {
  it("sends each email once per order", async () => {
    const orderId = await insertOrder("completed", "paid");
    await insertEmail(orderId);

    await expect(insertEmail(orderId)).rejects.toMatchObject(
      breaks("email_notifications_order_type_key"),
    );
  });

  it("records when an email was sent or gave up", async () => {
    const orderId = await insertOrder("completed", "paid");

    await expect(
      insertEmail(orderId, { status: "sent" }),
    ).rejects.toMatchObject(breaks("email_notifications_sent_check"));
    await expect(
      insertEmail(orderId, { status: "dead" }),
    ).rejects.toMatchObject(breaks("email_notifications_dead_check"));
    await expect(
      insertEmail(orderId, { status: "sent", sent: true }),
    ).resolves.toBeTruthy();
  });
});
