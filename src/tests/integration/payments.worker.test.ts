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
  ChargeResult,
  PaymentProvider,
} from "../../features/payments/paymentProvider.js";
import type { EmailsProducer } from "../../features/emails/emails.producer.js";
import { startPaymentsConsumer } from "../../features/payments/payments.consumer.js";
import type { PaymentsProducer } from "../../features/payments/payments.producer.js";
import {
  createPaymentsDeadLetterQueue,
  createPaymentsQueue,
  PAYMENTS_DEAD_LETTER_QUEUE,
  PAYMENTS_QUEUE,
} from "../../features/payments/payments.queue.js";
import { createPostgresPaymentsRepository } from "../../features/payments/payments.repository.postgres.js";
import { createPaymentsService } from "../../features/payments/payments.service.js";
import type { PaymentJob } from "../../features/payments/payments.types.js";
import type { Logger } from "../../infrastructure/createLogger.js";
import {
  PermanentJobError,
  type DeadLetter,
} from "../../infrastructure/queue/jobQueue.js";
import { createTestConfig } from "../helpers/createTestConfig.js";
import { createTestDatabase } from "../helpers/createTestDatabase.js";
import { createTestLogger } from "../helpers/createTestLogger.js";
import { resetDatabase } from "../helpers/resetDatabase.js";

// A real payments worker against the test database and queue Redis, with
// a provider the test controls.

const { url } = createTestConfig().queue;
const database = createTestDatabase();
const paymentsRepository = createPostgresPaymentsRepository({ database });

// Seen from outside, to read the jobs and clear them.
const paymentsQueue = new Queue<PaymentJob>(PAYMENTS_QUEUE, {
  connection: { url },
});
const deadLetters = new Queue<DeadLetter<PaymentJob>>(
  PAYMENTS_DEAD_LETTER_QUEUE,
  { connection: { url } },
);

const clearQueues = () =>
  Promise.all([
    paymentsQueue.obliterate({ force: true }),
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
});

afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups.length = 0;
  emailsProducer.send.mockClear();
  paymentsProducer.send.mockClear();
  await clearQueues();
});

afterAll(async () => {
  await paymentsQueue.close();
  await deadLetters.close();
  await database.close();
});

// An order waiting for its charge, as placing it leaves it.
const orderWithCharge = async ({
  status = "pending",
  paymentStatus = "processing",
} = {}) => {
  const orderId = randomUUID();
  const attemptId = randomUUID();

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
  await database.query(
    `
      INSERT INTO payment_attempts (id, order_id, kind, amount_minor)
      VALUES ($1, $2, 'charge', 1200)
    `,
    [attemptId, orderId],
  );

  return { orderId, attemptId };
};

const attemptRow = async (attemptId: string) =>
  (
    await database.query<{
      status: string;
      attempts: number;
      provider_reference: string | null;
      failure_reason: string | null;
      last_error: string | null;
      completed_at: Date | null;
      dead_at: Date | null;
    }>(
      `SELECT status, attempts, provider_reference, failure_reason,
         last_error, completed_at, dead_at
       FROM payment_attempts WHERE id = $1`,
      [attemptId],
    )
  ).rows[0]!;

const orderRow = async (orderId: string) =>
  (
    await database.query<{ status: string; payment_status: string }>(
      "SELECT status, payment_status FROM orders WHERE id = $1",
      [orderId],
    )
  ).rows[0]!;

// The order's payment attempts: its charges and refunds.
const attemptsOf = async (orderId: string) =>
  (
    await database.query<{
      id: string;
      kind: string;
      status: string;
      amount_minor: number;
    }>(
      `SELECT id, kind, status, amount_minor FROM payment_attempts
       WHERE order_id = $1 ORDER BY created_at`,
      [orderId],
    )
  ).rows;

// The order's emails, as saved for the emails worker.
const emailsOf = async (orderId: string) =>
  (
    await database.query<{ id: string; type: string; status: string }>(
      "SELECT id, type, status FROM email_notifications WHERE order_id = $1",
      [orderId],
    )
  ).rows;

const completedOrdersCount = async () =>
  (
    await database.query<{ completed_orders_count: number }>(
      "SELECT completed_orders_count FROM customers WHERE id = 'cust_001'",
    )
  ).rows[0]!.completed_orders_count;

// Answers with each of `answers` in turn, then keeps giving the last one;
// an Error is thrown, as when the provider gives no answer.
const providerAnswering = (...answers: (ChargeResult | Error)[]) => {
  const charge = vi.fn<PaymentProvider["charge"]>(async () => {
    const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
    if (answer instanceof Error) throw answer;
    return answer;
  });
  return { charge, refund: vi.fn(), isAvailable: async () => true };
};

const SUCCEEDED: ChargeResult = { outcome: "succeeded", reference: "ch_123" };
const DECLINED: ChargeResult = {
  outcome: "declined",
  reason: "Insufficient funds",
};

// The emails the payments asked for.
const emailsProducer = {
  send: vi.fn<EmailsProducer["send"]>(async () => true),
};

// The refunds the payments asked for.
const paymentsProducer = {
  send: vi.fn<PaymentsProducer["send"]>(async () => true),
};

const serviceWith = (
  paymentProvider: PaymentProvider,
  logger: Logger = createTestLogger(),
) =>
  createPaymentsService({
    paymentsRepository,
    paymentProvider,
    emailsProducer,
    paymentsProducer,
    logger,
  });

// Starts a worker, and returns a queue to add jobs to. Three tries with no
// wait between them, so the dead-letter test is quick.
const startWorker = (paymentProvider: PaymentProvider) => {
  const logger = createTestLogger();
  const queue = createPaymentsQueue({
    url,
    logger,
    jobOptions: { attempts: 3, removeOnComplete: true, removeOnFail: true },
  });
  const deadLetterQueue = createPaymentsDeadLetterQueue({ url, logger });
  const worker = startPaymentsConsumer({
    url,
    concurrency: 2,
    logger,
    paymentsService: serviceWith(paymentProvider, logger),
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

describe("payments worker", () => {
  it("charges the order's total with the attempt's id as the key, and pays the order", async () => {
    const provider = providerAnswering(SUCCEEDED);
    const queue = startWorker(provider);
    const { orderId, attemptId } = await orderWithCharge();

    await queue.add(attemptId, { attemptId });

    await waitFor(async () => {
      expect((await attemptRow(attemptId)).status).toBe("succeeded");
    });
    expect(await attemptRow(attemptId)).toMatchObject({
      attempts: 1,
      provider_reference: "ch_123",
      failure_reason: null,
      completed_at: expect.any(Date),
    });
    expect(await orderRow(orderId)).toEqual({
      status: "completed",
      payment_status: "paid",
    });
    expect(await completedOrdersCount()).toBe(1);
    expect(provider.charge).toHaveBeenCalledWith({
      idempotencyKey: attemptId,
      orderId,
      amountMinor: 1200,
      currency: "GBP",
    });
  });

  it("asks for the paid order's confirmation email, and queues it", async () => {
    const queue = startWorker(providerAnswering(SUCCEEDED));
    const { orderId, attemptId } = await orderWithCharge();

    await queue.add(attemptId, { attemptId });

    await waitFor(async () => {
      expect(await emailsOf(orderId)).toHaveLength(1);
    });
    const [email] = await emailsOf(orderId);
    expect(email).toMatchObject({
      type: "order_confirmation",
      status: "pending",
    });
    await waitFor(async () => {
      expect(emailsProducer.send).toHaveBeenCalledWith(email!.id);
    });
  });

  it("records a decline, and leaves the order waiting for another try", async () => {
    const queue = startWorker(providerAnswering(DECLINED));
    const { orderId, attemptId } = await orderWithCharge();

    await queue.add(attemptId, { attemptId });

    await waitFor(async () => {
      expect((await attemptRow(attemptId)).status).toBe("failed");
    });
    expect(await attemptRow(attemptId)).toMatchObject({
      failure_reason: "Insufficient funds",
      completed_at: expect.any(Date),
    });
    expect(await orderRow(orderId)).toEqual({
      status: "pending",
      payment_status: "failed",
    });
    expect(await completedOrdersCount()).toBe(0);
    expect(await emailsOf(orderId)).toEqual([]);
    expect(emailsProducer.send).not.toHaveBeenCalled();
  });

  it("asks again with the same key when the provider gives no answer", async () => {
    const provider = providerAnswering(
      new Error("Provider timed out"),
      SUCCEEDED,
    );
    const queue = startWorker(provider);
    const { orderId, attemptId } = await orderWithCharge();

    await queue.add(attemptId, { attemptId });

    await waitFor(async () => {
      expect((await attemptRow(attemptId)).status).toBe("succeeded");
    });
    expect(await attemptRow(attemptId)).toMatchObject({
      attempts: 2,
      last_error: "Provider timed out",
    });
    expect((await orderRow(orderId)).payment_status).toBe("paid");
    const keys = provider.charge.mock.calls.map(
      ([request]) => request.idempotencyKey,
    );
    expect(keys).toEqual([attemptId, attemptId]);
  });

  it("marks the attempt dead and dead-letters the job after the last try", async () => {
    const queue = startWorker(
      providerAnswering(new Error("Provider unreachable")),
    );
    const { orderId, attemptId } = await orderWithCharge();

    await queue.add(attemptId, { attemptId });

    await waitFor(async () => {
      expect(await deadLetters.getJob(attemptId)).toBeDefined();
    });
    expect((await deadLetters.getJob(attemptId))!.data).toMatchObject({
      data: { attemptId },
      error: "Provider unreachable",
      attempts: 3,
    });
    expect(await attemptRow(attemptId)).toMatchObject({
      status: "dead",
      attempts: 3,
      last_error: "Provider unreachable",
      dead_at: expect.any(Date),
    });
    // The provider may have charged, so the order still waits.
    expect(await orderRow(orderId)).toEqual({
      status: "pending",
      payment_status: "processing",
    });
  });

  it("dead-letters a job whose attempt doesn't exist, without retrying", async () => {
    const provider = providerAnswering(SUCCEEDED);
    const queue = startWorker(provider);
    const attemptId = randomUUID();

    await queue.add(attemptId, { attemptId });

    await waitFor(async () => {
      expect(await deadLetters.getJob(attemptId)).toBeDefined();
    });
    expect((await deadLetters.getJob(attemptId))!.data.attempts).toBe(1);
    expect(provider.charge).not.toHaveBeenCalled();
  });
});

describe("payments service", () => {
  it("doesn't ask the provider again for an attempt that has its answer", async () => {
    const provider = providerAnswering(SUCCEEDED);
    const service = serviceWith(provider);
    const { orderId, attemptId } = await orderWithCharge();

    await service.process(attemptId);
    await service.process(attemptId);

    expect(provider.charge).toHaveBeenCalledTimes(1);
    expect((await attemptRow(attemptId)).attempts).toBe(1);
    expect(await completedOrdersCount()).toBe(1);
    expect(await emailsOf(orderId)).toHaveLength(1);
    expect(emailsProducer.send).toHaveBeenCalledTimes(1);
  });

  it("fails for good when the attempt doesn't exist", async () => {
    await expect(
      serviceWith(providerAnswering(SUCCEEDED)).process(randomUUID()),
    ).rejects.toBeInstanceOf(PermanentJobError);
  });

  it("refunds a charge that arrives after the order expired, and leaves the order abandoned", async () => {
    const logger = createTestLogger();
    const { orderId, attemptId } = await orderWithCharge({
      status: "abandoned",
      paymentStatus: "expired",
    });

    await serviceWith(providerAnswering(SUCCEEDED), logger).process(attemptId);

    expect((await attemptRow(attemptId)).status).toBe("succeeded");
    expect(await orderRow(orderId)).toEqual({
      status: "abandoned",
      payment_status: "refund_pending",
    });
    expect(await completedOrdersCount()).toBe(0);
    expect(await emailsOf(orderId)).toEqual([]);

    const refund = (await attemptsOf(orderId)).find((a) => a.kind === "refund");
    expect(refund).toMatchObject({ status: "requested", amount_minor: 1200 });
    expect(paymentsProducer.send).toHaveBeenCalledWith(refund!.id);
    expect(logger.warn).toHaveBeenCalledWith(
      "Payment answered after the order stopped waiting",
      expect.objectContaining({
        attemptId,
        outcome: "succeeded",
        refundId: refund!.id,
      }),
    );
  });
});

describe("refunds", () => {
  // A paid order whose customer asked for a refund, as the API leaves it.
  const paidOrderWithRefund = async () => {
    const { orderId, attemptId: chargeId } = await orderWithCharge({
      status: "completed",
      paymentStatus: "refund_pending",
    });
    await database.query(
      `UPDATE payment_attempts
       SET status = 'succeeded', provider_reference = 'ch_123',
         completed_at = now()
       WHERE id = $1`,
      [chargeId],
    );
    const refundId = randomUUID();
    await database.query(
      `
        INSERT INTO payment_attempts (id, order_id, kind, amount_minor)
        VALUES ($1, $2, 'refund', 1200)
      `,
      [refundId, orderId],
    );

    return { orderId, refundId };
  };

  // Refunds every time, or throws each Error in turn first.
  const refunding = (...errors: Error[]) => {
    const provider = providerAnswering(SUCCEEDED);
    const refund = vi.fn<PaymentProvider["refund"]>(async () => {
      const error = errors.shift();
      if (error) throw error;
      return { reference: "re_456" };
    });
    return { ...provider, refund };
  };

  const refundRow = async (attemptId: string) =>
    (
      await database.query<{
        status: string;
        attempts: number;
        provider_reference: string | null;
        completed_at: Date | null;
      }>(
        `SELECT status, attempts, provider_reference, completed_at
         FROM payment_attempts WHERE id = $1`,
        [attemptId],
      )
    ).rows[0]!;

  it("gives back the order's charge, and marks the order refunded", async () => {
    const provider = refunding();
    const queue = startWorker(provider);
    const { orderId, refundId } = await paidOrderWithRefund();

    await queue.add(refundId, { attemptId: refundId });

    await waitFor(async () => {
      expect((await refundRow(refundId)).status).toBe("succeeded");
    });
    expect(await refundRow(refundId)).toMatchObject({
      attempts: 1,
      provider_reference: "re_456",
      completed_at: expect.any(Date),
    });
    expect(await orderRow(orderId)).toEqual({
      status: "completed",
      payment_status: "refunded",
    });
    expect(provider.refund).toHaveBeenCalledWith({
      idempotencyKey: refundId,
      chargeReference: "ch_123",
      amountMinor: 1200,
      currency: "GBP",
    });
    expect(provider.charge).not.toHaveBeenCalled();
  });

  it("asks for the refund confirmation email, and queues it", async () => {
    const { orderId, refundId } = await paidOrderWithRefund();

    await serviceWith(refunding()).process(refundId);

    const emails = await emailsOf(orderId);
    expect(emails).toMatchObject([
      { type: "refund_confirmation", status: "pending" },
    ]);
    expect(emailsProducer.send).toHaveBeenCalledWith(emails[0]!.id);
  });

  it("asks again with the same key when the provider gives no answer", async () => {
    const provider = refunding(new Error("Provider timed out"));
    const queue = startWorker(provider);
    const { orderId, refundId } = await paidOrderWithRefund();

    await queue.add(refundId, { attemptId: refundId });

    await waitFor(async () => {
      expect((await orderRow(orderId)).payment_status).toBe("refunded");
    });
    expect(
      provider.refund.mock.calls.map(([request]) => request.idempotencyKey),
    ).toEqual([refundId, refundId]);
  });

  it("marks the refund dead after the last try, the order still waiting", async () => {
    const queue = startWorker(
      refunding(...Array.from({ length: 3 }, () => new Error("Down"))),
    );
    const { orderId, refundId } = await paidOrderWithRefund();

    await queue.add(refundId, { attemptId: refundId });

    await waitFor(async () => {
      expect(await deadLetters.getJob(refundId)).toBeDefined();
    });
    expect((await refundRow(refundId)).status).toBe("dead");
    expect((await orderRow(orderId)).payment_status).toBe("refund_pending");
  });

  it("refunds once when the job runs twice", async () => {
    const provider = refunding();
    const service = serviceWith(provider);
    const { refundId } = await paidOrderWithRefund();

    await service.process(refundId);
    await service.process(refundId);

    expect(provider.refund).toHaveBeenCalledTimes(1);
  });

  it("takes the order off its customer's completed orders", async () => {
    await database.query(
      "UPDATE customers SET completed_orders_count = 3 WHERE id = 'cust_001'",
    );
    const { refundId } = await paidOrderWithRefund();

    await serviceWith(refunding()).process(refundId);
    await serviceWith(refunding()).process(refundId);

    expect(await completedOrdersCount()).toBe(2);
  });

  it("leaves the count of an abandoned order's customer, never counted", async () => {
    await database.query(
      "UPDATE customers SET completed_orders_count = 3 WHERE id = 'cust_001'",
    );
    const { orderId, refundId } = await paidOrderWithRefund();
    await database.query(
      "UPDATE orders SET status = 'abandoned' WHERE id = $1",
      [orderId],
    );

    await serviceWith(refunding()).process(refundId);

    expect((await orderRow(orderId)).payment_status).toBe("refunded");
    expect(await completedOrdersCount()).toBe(3);
  });

  it("never takes the count below 0", async () => {
    const { refundId } = await paidOrderWithRefund();

    await serviceWith(refunding()).process(refundId);

    expect(await completedOrdersCount()).toBe(0);
  });

  it("fails for good a refund of an order that was never charged", async () => {
    const { orderId } = await orderWithCharge({
      status: "completed",
      paymentStatus: "refund_pending",
    });
    const refundId = randomUUID();
    await database.query(
      `UPDATE payment_attempts SET status = 'failed', failure_reason = 'x',
         completed_at = now() WHERE order_id = $1`,
      [orderId],
    );
    await database.query(
      `INSERT INTO payment_attempts (id, order_id, kind, amount_minor)
       VALUES ($1, $2, 'refund', 1200)`,
      [refundId, orderId],
    );

    await expect(
      serviceWith(refunding()).process(refundId),
    ).rejects.toBeInstanceOf(PermanentJobError);
  });
});
