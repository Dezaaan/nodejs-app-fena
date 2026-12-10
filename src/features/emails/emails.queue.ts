import type { JobsOptions } from "bullmq";

import type { Logger } from "../../infrastructure/createLogger.js";
import {
  createJobQueue,
  type DeadLetter,
  type JobQueue,
} from "../../infrastructure/queue/jobQueue.js";
import type { EmailJob } from "./emails.types.js";

// Emails have a queue of their own, apart from payments, so a backlog of
// emails never delays a payment and their workers scale on their own.
export const EMAILS_QUEUE = "emails";

// Email jobs that failed every try: the email server couldn't take them.
// Nobody consumes it; the redrive job sends them again once the server is
// back.
export const EMAILS_DEAD_LETTER_QUEUE = "emails-dead-letter";

export const EMAIL_JOB_OPTIONS: JobsOptions = {
  // An email can wait, so the tries are spread out more than a payment's:
  // 5, 10, 20 and 40 s between them, over a minute in all, before the job
  // goes to the dead-letter queue.
  attempts: 5,
  backoff: { type: "exponential", delay: 5_000 },
  // The email's row keeps the record. Removing the job lets the same email
  // be queued again: by the outbox relay, or from the dead-letter queue.
  removeOnComplete: true,
  removeOnFail: true,
};

type Options = {
  url: string;
  logger: Logger;
  jobOptions?: JobsOptions;
};

export const createEmailsQueue = ({
  url,
  logger,
  jobOptions = EMAIL_JOB_OPTIONS,
}: Options): JobQueue<EmailJob> =>
  createJobQueue<EmailJob>({ name: EMAILS_QUEUE, url, logger, jobOptions });

export const createEmailsDeadLetterQueue = ({
  url,
  logger,
}: Omit<Options, "jobOptions">): JobQueue<DeadLetter<EmailJob>> =>
  createJobQueue<DeadLetter<EmailJob>>({
    name: EMAILS_DEAD_LETTER_QUEUE,
    url,
    logger,
    jobOptions: {},
  });
