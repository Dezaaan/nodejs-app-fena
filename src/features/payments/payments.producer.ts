import type { Logger } from "../../infrastructure/createLogger.js";
import type { JobQueue } from "../../infrastructure/queue/jobQueue.js";
import type { PaymentJob } from "./payments.types.js";

// Adds payment attempts to the payments queue, for a payments worker to
// carry out. Used by the API once the attempt's row is committed.
export type PaymentsProducer = {
  // Never throws, and tells whether the job was added. The attempt is
  // already saved, so the customer's request has succeeded either way: if
  // the queue can't be reached, the outbox relay queues the attempt later
  // from its row.
  send(attemptId: string): Promise<boolean>;
};

type Dependencies = {
  queue: JobQueue<PaymentJob>;
  logger: Logger;
};

export const createPaymentsProducer = ({
  queue,
  logger,
}: Dependencies): PaymentsProducer => ({
  send: async (attemptId) => {
    try {
      // The attempt's id is the job id, so sending it twice queues it once.
      await queue.add(attemptId, { attemptId });

      return true;
    } catch (error) {
      logger.warn("Failed to queue a payment, left for the outbox relay", {
        attemptId,
        error,
      });

      return false;
    }
  },
});
