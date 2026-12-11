import { randomUUID } from "node:crypto";
import { Queue } from "bullmq";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createEmailsProducer } from "../../features/emails/emails.producer.js";
import {
  createEmailsQueue,
  EMAILS_QUEUE,
} from "../../features/emails/emails.queue.js";
import { createEmailsRelay } from "../../features/emails/emails.relay.js";
import { createPostgresEmailsRepository } from "../../features/emails/emails.repository.postgres.js";
import type { EmailJob } from "../../features/emails/emails.types.js";
import { createPaymentsProducer } from "../../features/payments/payments.producer.js";
import {
  createPaymentsQueue,
  PAYMENTS_QUEUE,
} from "../../features/payments/payments.queue.js";
import { createPaymentsRelay } from "../../features/payments/payments.relay.js";
import { createPostgresPaymentsRepository } from "../../features/payments/payments.repository.postgres.js";
import type { PaymentJob } from "../../features/payments/payments.types.js";
import { createTestConfig } from "../helpers/createTestConfig.js";
import { createTestDatabase } from "../helpers/createTestDatabase.js";
import { createTestLogger } from "../helpers/createTestLogger.js";
import { resetDatabase } from "../helpers/resetDatabase.js";

// The outbox relay against the test database and queue Redis: rows whose
// job was lost are queued again.

const { url } = createTestConfig().queue;
const database = createTestDatabase();
const logger = createTestLogger();

const paymentsQueue = createPaymentsQueue({ url, logger });
const emailsQueue = createEmailsQueue({ url, logger });

const paymentsRelay = createPaymentsRelay({
  paymentsRepository: createPostgresPaymentsRepository({ database }),
  producer: createPaymentsProducer({ queue: paymentsQueue, logger }),
  logger,
});
const emailsRelay = createEmailsRelay({
  emailsRepository: createPostgresEmailsRepository({ database }),
  producer: createEmailsProducer({ queue: emailsQueue, logger }),
  logger,
});

// Seen from outside, to read the jobs.
const paymentJobs = new Queue<PaymentJob>(PAYMENTS_QUEUE, {
  connection: { url },
});
const emailJobs = new Queue<EmailJob>(EMAILS_QUEUE, { connection: { url } });

const queuedIds = async (queue: Queue<PaymentJob> | Queue<EmailJob>) =>
  (await queue.getWaiting()).map((job) => job.id).sort();

beforeEach(async () => {
  await resetDatabase(database);
  await paymentJobs.obliterate({ force: true });
  await emailJobs.obliterate({ force: true });
  await database.query(`
    INSERT INTO customers (id, name, email, delivery_country, order_currency)
    VALUES ('cust_001', 'Oliver Bennett', 'oliver@example.com', 'GB', 'GBP')
  `);
});

afterAll(async () => {
  await paymentJobs.obliterate({ force: true });
  await emailJobs.obliterate({ force: true });
  await Promise.all([
    paymentJobs.close(),
    emailJobs.close(),
    paymentsQueue.close(),
    emailsQueue.close(),
  ]);
  await database.close();
});

const anOrder = async () => {
  const orderId = randomUUID();

  await database.query(
    `
      INSERT INTO orders (
        id, customer_id, delivery_country, currency, vat_rate,
        subtotal_minor, discount_minor, vat_minor, total_minor,
        status, payment_status, expires_at
      )
      VALUES (
        $1, 'cust_001', 'GB', 'GBP', 20, 1000, 0, 200, 1200,
        'pending', 'processing', now() + interval '10 minutes'
      )
    `,
    [orderId],
  );

  return orderId;
};

// An attempt in `status`, last changed `changedAgo` ago.
const attempt = async (status: string, changedAgo: string) => {
  const id = randomUUID();

  await database.query(
    `
      INSERT INTO payment_attempts (
        id, order_id, kind, status, amount_minor, failure_reason,
        provider_reference, completed_at, dead_at, updated_at
      )
      VALUES (
        $1, $2, 'charge', $3::text, 1200,
        CASE WHEN $3 = 'failed' THEN 'Card declined' END,
        CASE WHEN $3 = 'succeeded' THEN 'ch_123' END,
        CASE WHEN $3 IN ('succeeded', 'failed') THEN now() END,
        CASE WHEN $3 = 'dead' THEN now() END,
        now() - $4::interval
      )
    `,
    [id, await anOrder(), status, changedAgo],
  );

  return id;
};

// An email in `status`, last changed `changedAgo` ago.
const email = async (status: string, changedAgo: string) => {
  const id = randomUUID();

  await database.query(
    `
      INSERT INTO email_notifications (
        id, order_id, type, status, sent_at, dead_at, updated_at
      )
      VALUES (
        $1, $2, 'order_confirmation', $3::text,
        CASE WHEN $3 = 'sent' THEN now() END,
        CASE WHEN $3 = 'dead' THEN now() END,
        now() - $4::interval
      )
    `,
    [id, await anOrder(), status, changedAgo],
  );

  return id;
};

const updatedAt = async (table: string, id: string) =>
  (
    await database.query<{ updated_at: Date }>(
      `SELECT updated_at FROM ${table} WHERE id = $1`,
      [id],
    )
  ).rows[0]!.updated_at;

describe("payments outbox relay", () => {
  it("queues again attempts left requested or processing", async () => {
    const requested = await attempt("requested", "3 minutes");
    const processing = await attempt("processing", "5 minutes");

    await expect(paymentsRelay.relay()).resolves.toBe(2);

    expect(await queuedIds(paymentJobs)).toEqual(
      [requested, processing].sort(),
    );
  });

  it("leaves attempts that changed lately: their job is alive", async () => {
    await attempt("requested", "30 seconds");
    await attempt("processing", "1 minute");

    await expect(paymentsRelay.relay()).resolves.toBe(0);

    expect(await queuedIds(paymentJobs)).toEqual([]);
  });

  it("leaves answered and dead attempts", async () => {
    await attempt("succeeded", "1 hour");
    await attempt("failed", "1 hour");
    await attempt("dead", "1 hour");

    await expect(paymentsRelay.relay()).resolves.toBe(0);
  });

  it("marks the attempt, so the next run doesn't take it again", async () => {
    const id = await attempt("requested", "3 minutes");
    const before = await updatedAt("payment_attempts", id);

    await paymentsRelay.relay();

    expect((await updatedAt("payment_attempts", id)).getTime()).toBeGreaterThan(
      before.getTime(),
    );
    await expect(paymentsRelay.relay()).resolves.toBe(0);
  });

  it("doesn't queue twice an attempt whose job is still there", async () => {
    const id = await attempt("requested", "3 minutes");
    await paymentsQueue.add(id, { attemptId: id });

    await paymentsRelay.relay();

    expect(await paymentJobs.getWaitingCount()).toBe(1);
  });

  it("takes each attempt once when two runs happen at once", async () => {
    await Promise.all(
      Array.from({ length: 20 }, () => attempt("requested", "3 minutes")),
    );

    const counts = await Promise.all([
      paymentsRelay.relay(),
      paymentsRelay.relay(),
    ]);

    expect(counts[0] + counts[1]).toBe(20);
    expect(await paymentJobs.getWaitingCount()).toBe(20);
  });
});

describe("emails outbox relay", () => {
  it("queues again emails left pending or sending", async () => {
    const pending = await email("pending", "3 minutes");
    const sending = await email("sending", "5 minutes");

    await expect(emailsRelay.relay()).resolves.toBe(2);

    expect(await queuedIds(emailJobs)).toEqual([pending, sending].sort());
  });

  it("leaves emails that changed lately, were sent or are dead", async () => {
    await email("pending", "30 seconds");
    await email("sent", "1 hour");
    await email("dead", "1 hour");

    await expect(emailsRelay.relay()).resolves.toBe(0);

    expect(await queuedIds(emailJobs)).toEqual([]);
  });

  it("marks the email, so the next run doesn't take it again", async () => {
    await email("pending", "3 minutes");

    await emailsRelay.relay();

    await expect(emailsRelay.relay()).resolves.toBe(0);
  });
});
