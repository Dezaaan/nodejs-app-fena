import type { SentEmail } from "./sentEmails.service.js";

export type SentEmailResponseDto = {
  id: string;
  from: string;
  to: string;
  subject: string;
  sentAt: string;
  // Plain text, lines separated by "\n".
  text: string;
};

export const mapSentEmailToDto = (email: SentEmail): SentEmailResponseDto => ({
  id: email.id,
  from: email.from,
  to: email.to,
  subject: email.subject,
  sentAt: email.sentAt.toISOString(),
  text: email.text,
});
