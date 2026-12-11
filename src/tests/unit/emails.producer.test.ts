import { describe, expect, it, vi } from "vitest";

import { createEmailsProducer } from "../../features/emails/emails.producer.js";
import type { EmailJob } from "../../features/emails/emails.types.js";
import type { JobQueue } from "../../infrastructure/queue/jobQueue.js";
import { createTestLogger } from "../helpers/createTestLogger.js";

const queueWith = (add: JobQueue<EmailJob>["add"]): JobQueue<EmailJob> => ({
  add: vi.fn(add),
  remove: vi.fn(),
  schedule: vi.fn(),
  clear: vi.fn(),
  close: vi.fn(),
});

describe("emails producer", () => {
  it("queues the email under its own id", async () => {
    const queue = queueWith(async () => {});
    const producer = createEmailsProducer({
      queue,
      logger: createTestLogger(),
    });

    expect(await producer.send("email-1")).toBe(true);
    expect(queue.add).toHaveBeenCalledWith("email-1", { emailId: "email-1" });
  });

  it("logs and carries on when the queue can't be reached", async () => {
    const logger = createTestLogger();
    const producer = createEmailsProducer({
      queue: queueWith(async () => {
        throw new Error("Timed out after 5000 ms");
      }),
      logger,
    });

    expect(await producer.send("email-1")).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      "Failed to queue an email, left for the outbox relay",
      expect.objectContaining({ emailId: "email-1" }),
    );
  });
});
