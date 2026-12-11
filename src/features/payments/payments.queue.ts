import type { JobsOptions } from "bullmq";

import type { Logger } from "../../infrastructure/createLogger.js";
import {
  createJobQueue,
  type DeadLetter,
  type JobQueue,
} from "../../infrastructure/queue/jobQueue.js";
import type { PaymentJob } from "./payments.types.js";

// Payments have a queue of their own, apart from emails, so a backlog of
// one never delays the other and their workers scale on their own.
export const PAYMENTS_QUEUE = "payments";

// Payment jobs that failed every try: the provider couldn't be reached.
// Nobody consumes it; the redrive job sends them again once the provider
// is back.
export const PAYMENTS_DEAD_LETTER_QUEUE = "payments-dead-letter";

export const PAYMENT_JOB_OPTIONS: JobsOptions = {
  // Retries are for a provider that didn't answer; a decline is an answer
  // and is never retried. Waits 2, 4, 8 and 16 s between tries, about half
  // a minute in all, before the job goes to the dead-letter queue.
  attempts: 5,
  backoff: { type: "exponential", delay: 2_000 },
  // The attempt's row keeps the record. Removing the job lets the same
  // attempt be queued again: by the outbox relay, or from the dead-letter
  // queue.
  removeOnComplete: true,
  removeOnFail: true,
};

type Options = {
  url: string;
  logger: Logger;
  jobOptions?: JobsOptions;
};

export const createPaymentsQueue = ({
  url,
  logger,
  jobOptions = PAYMENT_JOB_OPTIONS,
}: Options): JobQueue<PaymentJob> =>
  createJobQueue<PaymentJob>({ name: PAYMENTS_QUEUE, url, logger, jobOptions });

export const createPaymentsDeadLetterQueue = ({
  url,
  logger,
}: Omit<Options, "jobOptions">): JobQueue<DeadLetter<PaymentJob>> =>
  createJobQueue<DeadLetter<PaymentJob>>({
    name: PAYMENTS_DEAD_LETTER_QUEUE,
    url,
    logger,
    jobOptions: {},
  });
