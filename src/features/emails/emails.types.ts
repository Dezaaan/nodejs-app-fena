// How they change: see the create-email-notifications migration.
export const EMAIL_TYPES = [
  "order_confirmation",
  "refund_confirmation",
] as const;

export type EmailType = (typeof EMAIL_TYPES)[number];

export const EMAIL_STATUSES = ["pending", "sending", "sent", "dead"] as const;

export type EmailStatus = (typeof EMAIL_STATUSES)[number];

// A job of the emails queue. Everything else is read from the email's row
// and its order when it is sent.
export type EmailJob = {
  emailId: string;
};
