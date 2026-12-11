import type { Logger } from "../../infrastructure/createLogger.js";
import type { PaymentsProducer } from "./payments.producer.js";
import type { PaymentsRepository } from "./payments.repository.js";

// The outbox relay for payments: queues again the attempts whose job was
// never added (the queue couldn't be reached after the attempt was saved)
// or was lost (the queue Redis lost its data). The attempt's id is the job
// id, so an attempt whose job is still there, waiting or retrying, is not
// queued twice.

// Longer than an attempt can go unchanged while its job is alive: a try
// marks it, and the longest wait between tries is 16 seconds.
export const RELAY_AFTER_MS = 2 * 60 * 1000;

// Attempts per query, and the most queries in one run; any left over are
// queued on the next run.
const BATCH_SIZE = 100;
const MAX_BATCHES = 10;

type Dependencies = {
  paymentsRepository: PaymentsRepository;
  producer: PaymentsProducer;
  logger: Logger;
};

export type PaymentsRelay = {
  // Answers with how many attempts were queued again.
  relay(): Promise<number>;
};

export const createPaymentsRelay = ({
  paymentsRepository,
  producer,
  logger,
}: Dependencies): PaymentsRelay => ({
  relay: async () => {
    let total = 0;

    for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
      const attemptIds = await paymentsRepository.takeStale(
        RELAY_AFTER_MS,
        BATCH_SIZE,
      );

      for (const attemptId of attemptIds) {
        logger.warn("Payment queued again by the outbox relay", {
          attemptId,
        });
        // Never throws; one it can't queue stays for the next run.
        await producer.send(attemptId);
      }

      total += attemptIds.length;

      if (attemptIds.length < BATCH_SIZE) break;
    }

    return total;
  },
});
