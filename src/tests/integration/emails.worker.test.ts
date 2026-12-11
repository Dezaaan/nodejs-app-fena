import { randomUUID } from "node:crypto";
import { Queue } from "bullmq";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type {
  EmailMessage,
  EmailSender,
} from "../../features/emails/emailSender.js";
import { startEmailsConsumer } from "../../features/emails/emails.consumer.js";
import {
  createEmailsDeadLetterQueue,
  createEmailsQueue,
  EMAILS_DEAD_LETTER_QUEUE,
  EMAILS_QUEUE,
} from "../../features/emails/emails.queue.js";
import { createPostgresEmailsRepository } from "../../features/emails/emails.repository.postgres.js";
import { createEmailsService } from "../../features/emails/emails.service.js";
import type { EmailJob } from "../../features/emails/emails.types.js";
import { createPostgresOrdersRepository } from "../../features/orders/orders.repository.postgres.js";
import type { Logger } from "../../infrastructure/createLogger.js";
import {
  PermanentJobError,
  type DeadLetter,
} from "../../infrastructure/queue/jobQueue.js";
import { createTestConfig } from "../helpers/createTestConfig.js";
import { createTestDatabase } from "../helpers/createTestDatabase.js";
import { createTestLogger } from "../helpers/createTestLogger.js";
import { resetDatabase } from "../helpers/resetDatabase.js";

// A real emails worker against the test database and queue Redis, with an
// email server the test controls.

const { url } = createTestConfig().queue;
const database = createTestDatabase();
const emailsRepository = createPostgresEmailsRepository({ database });
const ordersRepository = createPostgresOrdersRepository({ database });

// Seen from outside, to read the jobs and clear them.
const emailsQueue = new Queue<EmailJob>(EMAILS_QUEUE, { connection: { url } });
const deadLetters = new Queue<DeadLetter<EmailJob>>(EMAILS_DEAD_LETTER_QUEUE, {
  connection: { url },
});

const clearQueues = () =>
  Promise.all([
    emailsQueue.obliterate({ force: true }),
    deadLetters.obliterate({ force: true }),
  ]);

const cleanups: (() => Promise<void>)[] = [];

beforeEach(async () => {
  await resetDatabase(database);
  await clearQueues();
  await database.query(`
    INSERT INTO customers (id, name, email, delivery_country, order_currency)
    VALUES ('cust_001', 'Oliver Bennett', 'oliver@example.com', 'GB', 'GBP')
  `);
  await database.query(`
    INSERT INTO products (
      id, name, short_description, in_stock, allow_selling_when_out_of_stock,
      category, price_gbp_minor, price_eur_minor
    )
    VALUES ('prod_008', 'Desk Lamp', 'LED.', 30, false, NULL, 500, 600)
  `);
});

afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups.length = 0;
  await clearQueues();
});

afterAll(async () => {
  await emailsQueue.close();
  await deadLetters.close();
  await database.close();
});

// A paid order with its confirmation email waiting, as paying it leaves
// them.
const paidOrderWithEmail = async () => {
  const orderId = randomUUID();
  const emailId = randomUUID();

  await database.query(
    `
      INSERT INTO orders (
        id, customer_id, delivery_country, currency, vat_rate,
        subtotal_minor, discount_minor, vat_minor, total_minor,
        status, payment_status, expires_at
      )
      VALUES (
        $1, 'cust_001', 'GB', 'GBP', 20, 1000, 0, 200, 1200,
        'completed', 'paid', now() + interval '10 minutes'
      )
    `,
    [orderId],
  );
  await database.query(
    `
      INSERT INTO order_items (
        order_id, line_number, product_id, product_name, unit_price_minor,
        quantity, subtotal_minor, discount_minor, vat_minor, total_minor
      )
      VALUES ($1, 1, 'prod_008', 'Desk Lamp', 500, 2, 1000, 0, 200, 1200)
    `,
    [orderId],
  );
  await database.query(
    `
      INSERT INTO email_notifications (id, order_id, type)
      VALUES ($1, $2, 'order_confirmation')
    `,
    [emailId, orderId],
  );

  return { orderId, emailId };
};

const emailRow = async (emailId: string) =>
  (
    await database.query<{
      status: string;
      attempts: number;
      last_error: string | null;
      sent_at: Date | null;
      dead_at: Date | null;
    }>(
      `SELECT status, attempts, last_error, sent_at, dead_at
       FROM email_notifications WHERE id = $1`,
      [emailId],
    )
  ).rows[0]!;

const orderRow = async (orderId: string) =>
  (
    await database.query<{ status: string; payment_status: string }>(
      "SELECT status, payment_status FROM orders WHERE id = $1",
      [orderId],
    )
  ).rows[0]!;

// Takes each email, or throws each Error, of `answers` in turn, then
// keeps giving the last one. `undefined` takes the email.
const serverAnswering = (...answers: (Error | undefined)[]) => {
  const send = vi.fn<EmailSender["send"]>(async () => {
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    if (answer) throw answer;
  });
  return { send, isAvailable: async () => true };
};

const serviceWith = (
  emailSender: EmailSender,
  logger: Logger = createTestLogger(),
) =>
  createEmailsService({
    emailsRepository,
    emailSender,
    findOrder: (orderId) => ordersRepository.findOrderById(orderId),
    logger,
  });

// Starts a worker, and returns a queue to add jobs to. Three tries with no
// wait between them, so the dead-letter test is quick.
const startWorker = (emailSender: EmailSender) => {
  const logger = createTestLogger();
  const queue = createEmailsQueue({
    url,
    logger,
    jobOptions: { attempts: 3, removeOnComplete: true, removeOnFail: true },
  });
  const deadLetterQueue = createEmailsDeadLetterQueue({ url, logger });
  const worker = startEmailsConsumer({
    url,
    concurrency: 2,
    logger,
    emailsService: serviceWith(emailSender, logger),
    deadLetterQueue,
  });

  cleanups.push(async () => {
    await worker.close();
    await Promise.all([queue.close(), deadLetterQueue.close()]);
  });

  return queue;
};

const waitFor = (check: () => Promise<void>) =>
  vi.waitFor(check, { timeout: 10_000, interval: 50 });

describe("emails worker", () => {
  it("sends the order's confirmation to its customer, and marks it sent", async () => {
    const server = serverAnswering(undefined);
    const queue = startWorker(server);
    const { orderId, emailId } = await paidOrderWithEmail();

    await queue.add(emailId, { emailId });

    await waitFor(async () => {
      expect((await emailRow(emailId)).status).toBe("sent");
    });
    expect(await emailRow(emailId)).toMatchObject({
      attempts: 1,
      last_error: null,
      sent_at: expect.any(Date),
    });
    expect(server.send).toHaveBeenCalledWith({
      id: emailId,
      to: "oliver@example.com",
      subject: `Order #${orderId.slice(-8).toUpperCase()} confirmed`,
      text: expect.stringContaining("- Desk Lamp: 2 × £5.00 = £10.00"),
    } satisfies EmailMessage);
  });

  it("sends a refund confirmation for a refund email", async () => {
    const server = serverAnswering(undefined);
    const queue = startWorker(server);
    const { orderId } = await paidOrderWithEmail();
    const emailId = randomUUID();
    await database.query(
      `INSERT INTO email_notifications (id, order_id, type)
       VALUES ($1, $2, 'refund_confirmation')`,
      [emailId, orderId],
    );

    await queue.add(emailId, { emailId });

    await waitFor(async () => {
      expect((await emailRow(emailId)).status).toBe("sent");
    });
    expect(server.send).toHaveBeenCalledWith({
      id: emailId,
      to: "oliver@example.com",
      subject: `Order #${orderId.slice(-8).toUpperCase()} refunded`,
      text: expect.stringContaining("We have refunded £12.00"),
    } satisfies EmailMessage);
  });

  it("tries again when the email server fails, keeping the error", async () => {
    const server = serverAnswering(new Error("Connection refused"), undefined);
    const queue = startWorker(server);
    const { emailId } = await paidOrderWithEmail();

    await queue.add(emailId, { emailId });

    await waitFor(async () => {
      expect((await emailRow(emailId)).status).toBe("sent");
    });
    expect(await emailRow(emailId)).toMatchObject({
      attempts: 2,
      last_error: "Connection refused",
    });
    expect(server.send).toHaveBeenCalledTimes(2);
  });

  it("marks the email dead and dead-letters the job after the last try, leaving the order paid", async () => {
    const queue = startWorker(serverAnswering(new Error("Connection refused")));
    const { orderId, emailId } = await paidOrderWithEmail();

    await queue.add(emailId, { emailId });

    await waitFor(async () => {
      expect(await deadLetters.getJob(emailId)).toBeDefined();
    });
    expect((await deadLetters.getJob(emailId))!.data).toMatchObject({
      data: { emailId },
      error: "Connection refused",
      attempts: 3,
    });
    expect(await emailRow(emailId)).toMatchObject({
      status: "dead",
      attempts: 3,
      last_error: "Connection refused",
      dead_at: expect.any(Date),
    });
    expect(await orderRow(orderId)).toEqual({
      status: "completed",
      payment_status: "paid",
    });
  });

  it("dead-letters a job whose email doesn't exist, without retrying", async () => {
    const server = serverAnswering(undefined);
    const queue = startWorker(server);
    const emailId = randomUUID();

    await queue.add(emailId, { emailId });

    await waitFor(async () => {
      expect(await deadLetters.getJob(emailId)).toBeDefined();
    });
    expect((await deadLetters.getJob(emailId))!.data.attempts).toBe(1);
    expect(server.send).not.toHaveBeenCalled();
  });
});

describe("emails service", () => {
  it("doesn't send an email again once it is sent", async () => {
    const server = serverAnswering(undefined);
    const service = serviceWith(server);
    const { emailId } = await paidOrderWithEmail();

    await service.process(emailId);
    await service.process(emailId);

    expect(server.send).toHaveBeenCalledTimes(1);
    expect((await emailRow(emailId)).attempts).toBe(1);
  });

  it("leaves a dead email for the redrive job", async () => {
    const server = serverAnswering(undefined);
    const service = serviceWith(server);
    const { emailId } = await paidOrderWithEmail();

    await service.markDead(emailId, new Error("Connection refused"));
    await service.process(emailId);

    expect(server.send).not.toHaveBeenCalled();
    expect((await emailRow(emailId)).status).toBe("dead");
  });

  it("fails for good when the email doesn't exist", async () => {
    await expect(
      serviceWith(serverAnswering(undefined)).process(randomUUID()),
    ).rejects.toBeInstanceOf(PermanentJobError);
  });
});
