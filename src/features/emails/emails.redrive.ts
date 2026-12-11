import type { Logger } from "../../infrastructure/createLogger.js";
import type {
  DeadLetter,
  JobQueue,
} from "../../infrastructure/queue/jobQueue.js";
import type { EmailSender } from "./emailSender.js";
import type { EmailsProducer } from "./emails.producer.js";
import type { EmailsRepository } from "./emails.repository.js";
import type { EmailJob } from "./emails.types.js";

// Sends dead emails again: emails no try got through, because the email
// server was down. Only once the server's health check passes, so they
// don't die again at once. The email keeps its id, its Message-ID, so a
// server that did take it can drop the repeat.
//
// The email's row is the record: it is put back to pending before its job
// is added, so if the queue can't be reached, the outbox relay queues it
// later.

// After this many redrives an email stays dead, for a person to look at.
export const MAX_REDRIVES = 5;

// Emails per query, and the most queries in one run; any left over are
// sent on the next run.
const BATCH_SIZE = 100;
const MAX_BATCHES = 10;

type Dependencies = {
  emailsRepository: EmailsRepository;
  emailSender: EmailSender;
  producer: EmailsProducer;
  deadLetterQueue: JobQueue<DeadLetter<EmailJob>>;
  logger: Logger;
};

export type EmailsRedrive = {
  // Answers with how many emails were sent again.
  redrive(): Promise<number>;
};

export const createEmailsRedrive = ({
  emailsRepository,
  emailSender,
  producer,
  deadLetterQueue,
  logger,
}: Dependencies): EmailsRedrive => ({
  redrive: async () => {
    const { waiting, givenUp } = await emailsRepository.countDead(MAX_REDRIVES);

    if (givenUp > 0) {
      logger.error("Dead emails need a person: sent again too often", {
        count: givenUp,
        maxRedrives: MAX_REDRIVES,
      });
    }

    if (waiting === 0) return 0;

    if (!(await emailSender.isAvailable())) {
      logger.warn("Email server unavailable, dead emails wait", {
        count: waiting,
      });

      return 0;
    }

    let total = 0;

    for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
      const emailIds = await emailsRepository.requeueDead(
        MAX_REDRIVES,
        BATCH_SIZE,
      );

      for (const emailId of emailIds) {
        logger.info("Dead email sent again", { emailId });

        // Never throws; one it can't queue is left for the outbox relay.
        await producer.send(emailId);

        // Its dead letter is done with. The row is the record, so one
        // left behind does no harm.
        await deadLetterQueue.remove(emailId).catch((error: unknown) => {
          logger.warn("Failed to remove an email's dead letter", {
            emailId,
            error,
          });
        });
      }

      total += emailIds.length;

      if (emailIds.length < BATCH_SIZE) break;
    }

    return total;
  },
});
