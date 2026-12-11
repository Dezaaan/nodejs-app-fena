import type { Logger } from "../../infrastructure/createLogger.js";
import { PermanentJobError } from "../../infrastructure/queue/jobQueue.js";
import type { Order } from "../orders/orders.types.js";
import type { EmailSender } from "./emailSender.js";
import type { EmailsRepository } from "./emails.repository.js";
import type { EmailType } from "./emails.types.js";
import { renderOrderConfirmation } from "./orderConfirmationEmail.js";
import { renderRefundConfirmation } from "./refundConfirmationEmail.js";

// What each type of email says, worked out from the order when it is sent.
const RENDERERS: Record<
  EmailType,
  (order: Order) => { subject: string; text: string }
> = {
  order_confirmation: renderOrderConfirmation,
  refund_confirmation: renderRefundConfirmation,
};

const SENT_MESSAGES: Record<EmailType, string> = {
  order_confirmation: "Order confirmation sent",
  refund_confirmation: "Refund confirmation sent",
};

// Sends emails: what the emails worker runs for each job. Sending only
// ever changes the email's row, never its order, so an email that fails
// leaves the payment and the order as they are.
export type EmailsService = {
  // Throws when the email server doesn't take the email, so the job is
  // retried.
  process(emailId: string): Promise<void>;

  // The job failed for good: the email waits for the redrive job.
  markDead(emailId: string, error: Error): Promise<void>;
};

type Dependencies = {
  emailsRepository: EmailsRepository;
  emailSender: EmailSender;
  // The order as its page shows it, read when the email is sent.
  findOrder: (orderId: string) => Promise<Order | null>;
  logger: Logger;
};

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export const createEmailsService = ({
  emailsRepository,
  emailSender,
  findOrder,
  logger,
}: Dependencies): EmailsService => {
  const process = async (emailId: string): Promise<void> => {
    const email = await emailsRepository.claim(emailId);

    if (!email) {
      const status = await emailsRepository.findStatus(emailId);

      if (status === null) {
        throw new PermanentJobError(`Email ${emailId} not found`);
      }

      // Already sent (the job ran twice), or dead and waiting for the
      // redrive job, which queues it again once it is pending.
      logger.info("Email skipped", { emailId, status });

      return;
    }

    const order = await findOrder(email.orderId);

    if (!order) {
      throw new PermanentJobError(`Order ${email.orderId} not found`);
    }

    const { subject, text } = RENDERERS[email.type](order);

    try {
      await emailSender.send({
        id: email.id,
        to: order.customerEmail,
        subject,
        text,
      });
    } catch (error) {
      // Kept so people can see why the email is late. The job's own error
      // is the one that matters, so a failure here is only logged.
      await emailsRepository
        .recordError(email.id, messageOf(error))
        .catch((recordError: unknown) => {
          logger.error("Failed to record an email error", {
            emailId,
            error: recordError,
          });
        });

      throw error;
    }

    if (!(await emailsRepository.markSent(email.id))) {
      logger.info("Email already marked sent", { emailId });

      return;
    }

    logger.info(SENT_MESSAGES[email.type], {
      emailId,
      orderId: order.id,
    });
  };

  return {
    process,
    markDead: (emailId, error) =>
      emailsRepository.markDead(emailId, error.message),
  };
};
