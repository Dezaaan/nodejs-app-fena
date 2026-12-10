import type { Logger } from "../../infrastructure/createLogger.js";
import type { JobQueue } from "../../infrastructure/queue/jobQueue.js";
import type { EmailJob } from "./emails.types.js";

// Adds emails to the emails queue, for an emails worker to send. Used once
// the email's row is committed, in the transaction that paid the order.
export type EmailsProducer = {
  // Never throws, and tells whether the job was added. The email is
  // already saved, so the payment has succeeded either way: if the queue
  // can't be reached, the outbox relay queues the email later from its row.
  send(emailId: string): Promise<boolean>;
};

type Dependencies = {
  queue: JobQueue<EmailJob>;
  logger: Logger;
};

export const createEmailsProducer = ({
  queue,
  logger,
}: Dependencies): EmailsProducer => ({
  send: async (emailId) => {
    try {
      // The email's id is the job id, so sending it twice queues it once.
      await queue.add(emailId, { emailId });

      return true;
    } catch (error) {
      logger.warn("Failed to queue an email, left for the outbox relay", {
        emailId,
        error,
      });

      return false;
    }
  },
});
