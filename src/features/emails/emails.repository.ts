import type { EmailStatus, EmailType } from "./emails.types.js";

// A claimed email: what to send, and about which order.
export type ClaimedEmail = {
  id: string;
  orderId: string;
  type: EmailType;
};

export type EmailsRepository = {
  // Takes the email for this worker and counts the try. An email still
  // sending is taken again: the worker that had it stopped, or a retry of
  // its job runs. Null when there is nothing to do (see findStatus).
  claim(emailId: string): Promise<ClaimedEmail | null>;

  // Null when there is no such email.
  findStatus(emailId: string): Promise<EmailStatus | null>;

  // Keeps the error of a try that failed, for people to see.
  recordError(emailId: string, error: string): Promise<void>;

  // False when the email was already marked sent (its job ran twice).
  markSent(emailId: string): Promise<boolean>;

  // No try got through: the email waits for the redrive job.
  markDead(emailId: string, error: string): Promise<void>;

  // Up to `limit` emails still waiting for a worker (pending) or being
  // sent (sending) that haven't changed for `olderThanMs`: their job may
  // have been lost, or never added. Each is marked as changed now, so the
  // next call doesn't take it again straight away, and two calls at once
  // never take the same one.
  takeStale(olderThanMs: number, limit: number): Promise<string[]>;

  // Puts up to `limit` dead emails sent again fewer than `maxRedrives`
  // times back to pending, oldest first, counting the redrive. Two calls
  // at once never take the same one.
  requeueDead(maxRedrives: number, limit: number): Promise<string[]>;

  // Dead emails that may still be sent again (`waiting`), and those that
  // were sent again `maxRedrives` times and wait for a person (`givenUp`).
  countDead(maxRedrives: number): Promise<{ waiting: number; givenUp: number }>;

  // The order's email of this type; `email` is null until it is asked
  // for (the order is paid, or refunded). Null when there is no such order.
  findOrderEmail(
    orderId: string,
    type: EmailType,
  ): Promise<{
    email: { id: string; status: EmailStatus; sentAt: Date | null } | null;
  } | null>;
};
