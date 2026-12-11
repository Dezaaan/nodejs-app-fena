import { orderNotFound } from "../orders/orders.errors.js";
import { emailNotSent } from "./emails.errors.js";
import type { EmailsRepository } from "./emails.repository.js";
import type { EmailType } from "./emails.types.js";
import type { DeliveredEmail, SimulatedMailbox } from "./simulatedMailbox.js";

// The emails customers were sent, as they received them: what the order's
// page shows when the customer opens their confirmation.

export type SentEmail = DeliveredEmail & {
  id: string;
  sentAt: Date;
};

export type SentEmailsService = {
  // Fails with ORDER_NOT_FOUND, or EMAIL_NOT_SENT until the email is sent.
  getEmail(orderId: string, type: EmailType): Promise<SentEmail>;
};

type Dependencies = {
  emailsRepository: EmailsRepository;
  mailbox: SimulatedMailbox;
};

export const createSentEmailsService = ({
  emailsRepository,
  mailbox,
}: Dependencies): SentEmailsService => ({
  getEmail: async (orderId, type) => {
    const found = await emailsRepository.findOrderEmail(orderId, type);

    if (!found) throw orderNotFound();

    const { email } = found;

    if (email?.status !== "sent" || !email.sentAt) throw emailNotSent();

    // Gone from the storage, e.g. a cleared development folder.
    const delivered = await mailbox.read(email.id);

    if (!delivered) throw emailNotSent();

    return { id: email.id, sentAt: email.sentAt, ...delivered };
  },
});
