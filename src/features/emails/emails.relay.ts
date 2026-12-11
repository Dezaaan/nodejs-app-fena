import type { Logger } from "../../infrastructure/createLogger.js";
import type { EmailsProducer } from "./emails.producer.js";
import type { EmailsRepository } from "./emails.repository.js";

// The outbox relay for emails: queues again the emails whose job was never
// added (the queue couldn't be reached after the order was paid) or was
// lost (the queue Redis lost its data). The email's id is the job id, so
// an email whose job is still there, waiting or retrying, is not queued
// twice.

// Longer than an email can go unchanged while its job is alive: a try
// marks it, and the longest wait between tries is 40 seconds.
export const RELAY_AFTER_MS = 2 * 60 * 1000;

// Emails per query, and the most queries in one run; any left over are
// queued on the next run.
const BATCH_SIZE = 100;
const MAX_BATCHES = 10;

type Dependencies = {
  emailsRepository: EmailsRepository;
  producer: EmailsProducer;
  logger: Logger;
};

export type EmailsRelay = {
  // Answers with how many emails were queued again.
  relay(): Promise<number>;
};

export const createEmailsRelay = ({
  emailsRepository,
  producer,
  logger,
}: Dependencies): EmailsRelay => ({
  relay: async () => {
    let total = 0;

    for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
      const emailIds = await emailsRepository.takeStale(
        RELAY_AFTER_MS,
        BATCH_SIZE,
      );

      for (const emailId of emailIds) {
        logger.warn("Email queued again by the outbox relay", { emailId });
        // Never throws; one it can't queue stays for the next run.
        await producer.send(emailId);
      }

      total += emailIds.length;

      if (emailIds.length < BATCH_SIZE) break;
    }

    return total;
  },
});
