import { describe, expect, it, vi } from "vitest";

import { createPaymentsProducer } from "../../features/payments/payments.producer.js";
import type { PaymentJob } from "../../features/payments/payments.types.js";
import type { JobQueue } from "../../infrastructure/queue/jobQueue.js";
import { createTestLogger } from "../helpers/createTestLogger.js";

const queueWith = (add: JobQueue<PaymentJob>["add"]): JobQueue<PaymentJob> => ({
  add: vi.fn(add),
  remove: vi.fn(),
  schedule: vi.fn(),
  clear: vi.fn(),
  close: vi.fn(),
});

describe("payments producer", () => {
  it("queues the attempt under its own id", async () => {
    const queue = queueWith(async () => {});
    const producer = createPaymentsProducer({
      queue,
      logger: createTestLogger(),
    });

    expect(await producer.send("attempt-1")).toBe(true);
    expect(queue.add).toHaveBeenCalledWith("attempt-1", {
      attemptId: "attempt-1",
    });
  });

  it("logs and carries on when the queue can't be reached", async () => {
    const logger = createTestLogger();
    const producer = createPaymentsProducer({
      queue: queueWith(async () => {
        throw new Error("Timed out after 5000 ms");
      }),
      logger,
    });

    expect(await producer.send("attempt-1")).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      "Failed to queue a payment, left for the outbox relay",
      expect.objectContaining({ attemptId: "attempt-1" }),
    );
  });
});
