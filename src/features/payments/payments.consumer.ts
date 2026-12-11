import type { Logger } from "../../infrastructure/createLogger.js";
import {
  startJobWorker,
  type DeadLetter,
  type JobQueue,
  type JobWorker,
} from "../../infrastructure/queue/jobQueue.js";
import { PAYMENTS_QUEUE } from "./payments.queue.js";
import type { PaymentsService } from "./payments.service.js";
import type { PaymentJob } from "./payments.types.js";

// Takes jobs off the payments queue and carries them out. Runs in a worker
// process started for this queue (worker.ts payments); start more of them
// to take more payments at once.

type Options = {
  url: string;
  concurrency: number;
  logger: Logger;
  paymentsService: PaymentsService;
  deadLetterQueue: JobQueue<DeadLetter<PaymentJob>>;
};

export const startPaymentsConsumer = ({
  url,
  concurrency,
  logger,
  paymentsService,
  deadLetterQueue,
}: Options): JobWorker =>
  startJobWorker<PaymentJob>({
    name: PAYMENTS_QUEUE,
    url,
    concurrency,
    logger,
    process: ({ attemptId }) => paymentsService.process(attemptId),
    deadLetter: {
      queue: deadLetterQueue,
      // The row first: it can't be lost, and the redrive job reads it.
      onDead: ({ attemptId }, error) =>
        paymentsService.markDead(attemptId, error),
    },
  });
