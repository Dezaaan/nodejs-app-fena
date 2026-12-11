// The service that delivers email (an SMTP server or an email API). The
// emails worker is its only caller, so a slow or failing email server
// never holds up a request or a payment.

export type EmailMessage = {
  // The email's own id. Sent as its Message-ID, and as the idempotency key
  // where the service takes one, so sending it again doesn't deliver a
  // second copy.
  id: string;
  to: string;
  subject: string;
  // Plain text: every email client shows it.
  text: string;
};

export type EmailSender = {
  // Throws when the email wasn't accepted (the server is down, timed out or
  // refused for now): the job tries again later with the same message.
  send(message: EmailMessage): Promise<void>;

  // Whether the server takes email now (its health check), so dead emails
  // are sent again only once it is back.
  isAvailable(): Promise<boolean>;
};
