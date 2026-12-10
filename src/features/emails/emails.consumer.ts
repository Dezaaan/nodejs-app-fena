import type { Logger } from "../../infrastructure/createLogger.js";
import {
  startJobWorker,
  type DeadLetter,
  type JobQueue,
  type JobWorker,
} from "../../infrastructure/queue/jobQueue.js";
import { EMAILS_QUEUE } from "./emails.queue.js";
import type { EmailsService } from "./emails.service.js";
import type { EmailJob } from "./emails.types.js";

// Takes jobs off the emails queue and sends them. Runs in a worker process
// started for this queue (worker.ts emails); start more of them to send
// more emails at once.

type Options = {
  url: string;
  concurrency: number;
  logger: Logger;
  emailsService: EmailsService;
  deadLetterQueue: JobQueue<DeadLetter<EmailJob>>;
};

export const startEmailsConsumer = ({
  url,
  concurrency,
  logger,
  emailsService,
  deadLetterQueue,
}: Options): JobWorker =>
  startJobWorker<EmailJob>({
    name: EMAILS_QUEUE,
    url,
    concurrency,
    logger,
    process: ({ emailId }) => emailsService.process(emailId),
    deadLetter: {
      queue: deadLetterQueue,
      // The row first: it can't be lost, and the redrive job reads it.
      onDead: ({ emailId }, error) => emailsService.markDead(emailId, error),
    },
  });
