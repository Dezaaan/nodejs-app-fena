import type { Logger } from "../../infrastructure/createLogger.js";
import type {
  DeadLetter,
  JobQueue,
} from "../../infrastructure/queue/jobQueue.js";
import type { PaymentProvider } from "./paymentProvider.js";
import type { PaymentsProducer } from "./payments.producer.js";
import type { PaymentsRepository } from "./payments.repository.js";
import type { PaymentJob } from "./payments.types.js";

// Sends dead payments again: attempts that got no answer on any try,
// because the provider was down. Only once the provider's health check
// passes, so they don't die again at once. The attempt keeps its id, the
// provider's idempotency key, so one the provider did charge isn't
// charged twice, and one whose order expired meanwhile is still asked
// again (a charge that went through is then refunded).
//
// The attempt's row is the record: it is put back to requested before its
// job is added, so if the queue can't be reached, the outbox relay queues
// it later.

// After this many redrives an attempt stays dead, for a person to look at.
export const MAX_REDRIVES = 5;

// Attempts per query, and the most queries in one run; any left over are
// sent on the next run.
const BATCH_SIZE = 100;
const MAX_BATCHES = 10;

type Dependencies = {
  paymentsRepository: PaymentsRepository;
  paymentProvider: PaymentProvider;
  producer: PaymentsProducer;
  deadLetterQueue: JobQueue<DeadLetter<PaymentJob>>;
  logger: Logger;
};

export type PaymentsRedrive = {
  // Answers with how many attempts were sent again.
  redrive(): Promise<number>;
};

export const createPaymentsRedrive = ({
  paymentsRepository,
  paymentProvider,
  producer,
  deadLetterQueue,
  logger,
}: Dependencies): PaymentsRedrive => ({
  redrive: async () => {
    const { waiting, givenUp } =
      await paymentsRepository.countDead(MAX_REDRIVES);

    if (givenUp > 0) {
      logger.error("Dead payments need a person: sent again too often", {
        count: givenUp,
        maxRedrives: MAX_REDRIVES,
      });
    }

    if (waiting === 0) return 0;

    if (!(await paymentProvider.isAvailable())) {
      logger.warn("Payment provider unavailable, dead payments wait", {
        count: waiting,
      });

      return 0;
    }

    let total = 0;

    for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
      const attemptIds = await paymentsRepository.requeueDead(
        MAX_REDRIVES,
        BATCH_SIZE,
      );

      for (const attemptId of attemptIds) {
        logger.info("Dead payment sent again", { attemptId });

        // Never throws; one it can't queue is left for the outbox relay.
        await producer.send(attemptId);

        // Its dead letter is done with. The row is the record, so one
        // left behind does no harm.
        await deadLetterQueue.remove(attemptId).catch((error: unknown) => {
          logger.warn("Failed to remove a payment's dead letter", {
            attemptId,
            error,
          });
        });
      }

      total += attemptIds.length;

      if (attemptIds.length < BATCH_SIZE) break;
    }

    return total;
  },
});
