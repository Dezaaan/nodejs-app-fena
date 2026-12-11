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

import type { EmailSender } from "../../features/emails/emailSender.js";
import { createEmailsProducer } from "../../features/emails/emails.producer.js";
import {
  createEmailsDeadLetterQueue,
  createEmailsQueue,
  EMAILS_DEAD_LETTER_QUEUE,
  EMAILS_QUEUE,
} from "../../features/emails/emails.queue.js";
import { createEmailsRedrive } from "../../features/emails/emails.redrive.js";
import { createPostgresEmailsRepository } from "../../features/emails/emails.repository.postgres.js";
import type { EmailJob } from "../../features/emails/emails.types.js";
import type { PaymentProvider } from "../../features/payments/paymentProvider.js";
import { startPaymentsConsumer } from "../../features/payments/payments.consumer.js";
import { createPaymentsProducer } from "../../features/payments/payments.producer.js";
import {
  createPaymentsDeadLetterQueue,
  createPaymentsQueue,
  PAYMENTS_DEAD_LETTER_QUEUE,
  PAYMENTS_QUEUE,
} from "../../features/payments/payments.queue.js";
import { createPaymentsRedrive } from "../../features/payments/payments.redrive.js";
import { createPostgresPaymentsRepository } from "../../features/payments/payments.repository.postgres.js";
import { createPaymentsService } from "../../features/payments/payments.service.js";
import type { PaymentJob } from "../../features/payments/payments.types.js";
import type { DeadLetter } from "../../infrastructure/queue/jobQueue.js";
import { createTestConfig } from "../helpers/createTestConfig.js";
import { createTestDatabase } from "../helpers/createTestDatabase.js";
import { createTestLogger } from "../helpers/createTestLogger.js";
import { resetDatabase } from "../helpers/resetDatabase.js";

// Sending dead payments and emails again, against the test database and
// queue Redis, with a provider and an email server the test takes down
// and brings back.

const { url } = createTestConfig().queue;
const database = createTestDatabase();
const paymentsRepository = createPostgresPaymentsRepository({ database });
const emailsRepository = createPostgresEmailsRepository({ database });

// Seen from outside, to read the jobs and clear them.
const paymentJobs = new Queue<PaymentJob>(PAYMENTS_QUEUE, {
  connection: { url },
});
const paymentDeadLetters = new Queue<DeadLetter<PaymentJob>>(
  PAYMENTS_DEAD_LETTER_QUEUE,
  { connection: { url } },
);
const emailJobs = new Queue<EmailJob>(EMAILS_QUEUE, { connection: { url } });
const emailDeadLetters = new Queue<DeadLetter<EmailJob>>(
  EMAILS_DEAD_LETTER_QUEUE,
  { connection: { url } },
);
const allQueues = [
  paymentJobs,
  paymentDeadLetters,
  emailJobs,
  emailDeadLetters,
];

const clearQueues = () =>
  Promise.all(allQueues.map((queue) => queue.obliterate({ force: true })));

const cleanups: (() => Promise<void>)[] = [];

beforeEach(async () => {
  await resetDatabase(database);
  await clearQueues();
  await database.query(`
    INSERT INTO customers (id, name, email, delivery_country, order_currency)
    VALUES ('cust_001', 'Oliver Bennett', 'oliver@example.com', 'GB', 'GBP')
  `);
});

afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups.length = 0;
  await clearQueues();
});

afterAll(async () => {
  await Promise.all(allQueues.map((queue) => queue.close()));
  await database.close();
});

// A service the test takes down and brings back.
const health = () => {
  let up = true;

  return {
    isAvailable: vi.fn(async () => up),
    set: (value: boolean) => {
      up = value;
    },
  };
};

const anOrder = async (status = "pending", paymentStatus = "processing") => {
  const orderId = randomUUID();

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
    [orderId, status, paymentStatus],
  );

  return orderId;
};

// A dead attempt, sent again `redrives` times so far, with its dead letter.
const deadAttempt = async (redrives = 0) => {
  const id = randomUUID();
  const orderId = await anOrder();

  await database.query(
    `
      INSERT INTO payment_attempts (
        id, order_id, kind, status, amount_minor, attempts, redrive_count,
        last_error, dead_at
      )
      VALUES (
        $1, $2, 'charge', 'dead', 1200, 5, $3, 'Provider unreachable', now()
      )
    `,
    [id, orderId, redrives],
  );
  await paymentDeadLetters.add(
    "payments-dead-letter",
    {
      data: { attemptId: id },
      error: "Provider unreachable",
      attempts: 5,
      deadAt: new Date().toISOString(),
    },
    { jobId: id },
  );

  return { id, orderId };
};

// A dead email, sent again `redrives` times so far, with its dead letter.
const deadEmail = async (redrives = 0) => {
  const id = randomUUID();

  await database.query(
    `
      INSERT INTO email_notifications (
        id, order_id, type, status, attempts, redrive_count, last_error,
        dead_at
      )
      VALUES (
        $1, $2, 'order_confirmation', 'dead', 5, $3,
        'Email server unavailable', now()
      )
    `,
    [id, await anOrder("completed", "paid"), redrives],
  );
  await emailDeadLetters.add(
    "emails-dead-letter",
    {
      data: { emailId: id },
      error: "Email server unavailable",
      attempts: 5,
      deadAt: new Date().toISOString(),
    },
    { jobId: id },
  );

  return id;
};

const row = async (table: string, id: string) =>
  (
    await database.query<{
      status: string;
      attempts: number;
      redrive_count: number;
    }>(`SELECT status, attempts, redrive_count FROM ${table} WHERE id = $1`, [
      id,
    ])
  ).rows[0]!;

const paymentsRedriveWith = (
  provider: Pick<PaymentProvider, "isAvailable">,
) => {
  const logger = createTestLogger();
  const queue = createPaymentsQueue({ url, logger });
  const deadLetterQueue = createPaymentsDeadLetterQueue({ url, logger });

  cleanups.push(async () => {
    await Promise.all([queue.close(), deadLetterQueue.close()]);
  });

  return {
    logger,
    redrive: createPaymentsRedrive({
      paymentsRepository,
      paymentProvider: { charge: vi.fn(), refund: vi.fn(), ...provider },
      producer: createPaymentsProducer({ queue, logger }),
      deadLetterQueue,
      logger,
    }),
  };
};

const emailsRedriveWith = (sender: Pick<EmailSender, "isAvailable">) => {
  const logger = createTestLogger();
  const queue = createEmailsQueue({ url, logger });
  const deadLetterQueue = createEmailsDeadLetterQueue({ url, logger });

  cleanups.push(async () => {
    await Promise.all([queue.close(), deadLetterQueue.close()]);
  });

  return {
    logger,
    redrive: createEmailsRedrive({
      emailsRepository,
      emailSender: { send: vi.fn(), ...sender },
      producer: createEmailsProducer({ queue, logger }),
      deadLetterQueue,
      logger,
    }),
  };
};

const waitingIds = async (queue: Queue<PaymentJob> | Queue<EmailJob>) =>
  (await queue.getWaiting()).map((job) => job.id).sort();

describe("payments redrive", () => {
  it("leaves dead payments while the provider is down", async () => {
    const { id } = await deadAttempt();
    const provider = health();
    provider.set(false);
    const { redrive, logger } = paymentsRedriveWith(provider);

    await expect(redrive.redrive()).resolves.toBe(0);

    expect((await row("payment_attempts", id)).status).toBe("dead");
    expect(await paymentJobs.getWaitingCount()).toBe(0);
    expect(logger.warn).toHaveBeenCalledWith(
      "Payment provider unavailable, dead payments wait",
      { count: 1 },
    );
  });

  it("sends them again once it is back, and removes their dead letters", async () => {
    const first = await deadAttempt();
    const second = await deadAttempt(2);
    const { redrive } = paymentsRedriveWith(health());

    await expect(redrive.redrive()).resolves.toBe(2);

    expect(await row("payment_attempts", first.id)).toEqual({
      status: "requested",
      attempts: 0,
      redrive_count: 1,
    });
    expect((await row("payment_attempts", second.id)).redrive_count).toBe(3);
    expect(await waitingIds(paymentJobs)).toEqual([first.id, second.id].sort());
    expect(await paymentDeadLetters.getWaitingCount()).toBe(0);
  });

  it("doesn't ask the provider when no payment is dead", async () => {
    const provider = health();
    const { redrive } = paymentsRedriveWith(provider);

    await expect(redrive.redrive()).resolves.toBe(0);

    expect(provider.isAvailable).not.toHaveBeenCalled();
  });

  it("gives up after 5 redrives, for a person to look at", async () => {
    const { id } = await deadAttempt(5);
    const { redrive, logger } = paymentsRedriveWith(health());

    await expect(redrive.redrive()).resolves.toBe(0);

    expect((await row("payment_attempts", id)).status).toBe("dead");
    expect(await paymentDeadLetters.getWaitingCount()).toBe(1);
    expect(logger.error).toHaveBeenCalledWith(
      "Dead payments need a person: sent again too often",
      { count: 1, maxRedrives: 5 },
    );
  });

  it("sends each payment once when two runs happen at once", async () => {
    await Promise.all(Array.from({ length: 10 }, () => deadAttempt()));
    const { redrive } = paymentsRedriveWith(health());

    const counts = await Promise.all([redrive.redrive(), redrive.redrive()]);

    expect(counts[0] + counts[1]).toBe(10);
    expect(await paymentJobs.getWaitingCount()).toBe(10);
  });

  it("pays an order whose payment died while the provider was down", async () => {
    // A payments worker, with a provider that is down and then comes back.
    const provider = health();
    provider.set(false);
    const charge = vi.fn<PaymentProvider["charge"]>(async () => {
      if (!(await provider.isAvailable())) {
        throw new Error("Payment provider unavailable");
      }
      return { outcome: "succeeded", reference: "ch_123" };
    });
    const logger = createTestLogger();
    const queue = createPaymentsQueue({
      url,
      logger,
      jobOptions: { attempts: 2, removeOnComplete: true, removeOnFail: true },
    });
    const deadLetterQueue = createPaymentsDeadLetterQueue({ url, logger });
    const worker = startPaymentsConsumer({
      url,
      concurrency: 1,
      logger,
      paymentsService: createPaymentsService({
        paymentsRepository,
        paymentProvider: {
          charge,
          refund: vi.fn(),
          isAvailable: provider.isAvailable,
        },
        emailsProducer: { send: vi.fn(async () => true) },
        paymentsProducer: { send: vi.fn(async () => true) },
        logger,
      }),
      deadLetterQueue,
    });
    cleanups.push(async () => {
      await worker.close();
      await Promise.all([queue.close(), deadLetterQueue.close()]);
    });

    const orderId = await anOrder();
    const attemptId = randomUUID();
    await database.query(
      `
        INSERT INTO payment_attempts (id, order_id, kind, amount_minor)
        VALUES ($1, $2, 'charge', 1200)
      `,
      [attemptId, orderId],
    );
    await queue.add(attemptId, { attemptId });

    await vi.waitFor(
      async () => {
        expect((await row("payment_attempts", attemptId)).status).toBe("dead");
        expect(await paymentDeadLetters.getWaitingCount()).toBe(1);
      },
      { timeout: 10_000, interval: 50 },
    );

    provider.set(true);
    await paymentsRedriveWith(provider).redrive.redrive();

    await vi.waitFor(
      async () => {
        expect((await row("payment_attempts", attemptId)).status).toBe(
          "succeeded",
        );
      },
      { timeout: 10_000, interval: 50 },
    );
    const order = await database.query<{ payment_status: string }>(
      "SELECT payment_status FROM orders WHERE id = $1",
      [orderId],
    );
    expect(order.rows[0]!.payment_status).toBe("paid");
    // Every try used the attempt's id as the key, so it is charged once.
    expect(
      new Set(charge.mock.calls.map(([request]) => request.idempotencyKey)),
    ).toEqual(new Set([attemptId]));
    expect(await paymentDeadLetters.getWaitingCount()).toBe(0);
  });
});

describe("emails redrive", () => {
  it("leaves dead emails while the server is down", async () => {
    const id = await deadEmail();
    const server = health();
    server.set(false);
    const { redrive, logger } = emailsRedriveWith(server);

    await expect(redrive.redrive()).resolves.toBe(0);

    expect((await row("email_notifications", id)).status).toBe("dead");
    expect(logger.warn).toHaveBeenCalledWith(
      "Email server unavailable, dead emails wait",
      { count: 1 },
    );
  });

  it("sends them again once it is back, and removes their dead letters", async () => {
    const id = await deadEmail();
    const { redrive } = emailsRedriveWith(health());

    await expect(redrive.redrive()).resolves.toBe(1);

    expect(await row("email_notifications", id)).toEqual({
      status: "pending",
      attempts: 0,
      redrive_count: 1,
    });
    expect(await waitingIds(emailJobs)).toEqual([id]);
    expect(await emailDeadLetters.getWaitingCount()).toBe(0);
  });

  it("gives up after 5 redrives, for a person to look at", async () => {
    const id = await deadEmail(5);
    const { redrive, logger } = emailsRedriveWith(health());

    await expect(redrive.redrive()).resolves.toBe(0);

    expect((await row("email_notifications", id)).status).toBe("dead");
    expect(logger.error).toHaveBeenCalledWith(
      "Dead emails need a person: sent again too often",
      { count: 1, maxRedrives: 5 },
    );
  });
});
