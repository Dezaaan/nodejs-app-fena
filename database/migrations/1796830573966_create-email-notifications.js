// Emails to send about an order. A row is both the record of the email and
// the outbox for the emails queue: it is written in the same transaction
// that marks the order paid, so an email is never lost, even if adding its
// job to the queue fails. Sending it never changes the order.
//
// status:
// - pending: waiting for an email worker (or to be queued again);
// - sending: a worker has claimed it;
// - sent: delivered;
// - dead: every retry failed. The redrive job puts it back to pending once
//   the email server is up again.
//
// The recipient is read from the customer when the email is sent, like
// the order reads it.
//
// The row's id is also the job id, so queueing it twice sends it once.

export const up = (pgm) => {
  pgm.createTable("email_notifications", {
    id: { type: "uuid", primaryKey: true },
    order_id: { type: "uuid", notNull: true, references: "orders" },
    type: {
      type: "varchar(40)",
      notNull: true,
      check: "type IN ('order_confirmation')",
    },
    status: {
      type: "varchar(20)",
      notNull: true,
      default: "pending",
      check: "status IN ('pending', 'sending', 'sent', 'dead')",
    },
    // Tries of the current job, and how many times a dead email was put
    // back. The redrive job stops after a few; then a person looks at it.
    attempts: {
      type: "integer",
      notNull: true,
      default: 0,
      check: "attempts >= 0",
    },
    redrive_count: {
      type: "integer",
      notNull: true,
      default: 0,
      check: "redrive_count >= 0",
    },
    last_error: { type: "text" },
    dead_at: { type: "timestamptz" },
    sent_at: { type: "timestamptz" },
    created_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("current_timestamp"),
    },
    updated_at: {
      type: "timestamptz",
      notNull: true,
      default: pgm.func("current_timestamp"),
    },
  });

  pgm.addConstraint("email_notifications", "email_notifications_sent_check", {
    check: "(status = 'sent') = (sent_at IS NOT NULL)",
  });
  pgm.addConstraint("email_notifications", "email_notifications_dead_check", {
    check: "status <> 'dead' OR dead_at IS NOT NULL",
  });

  // Each email is sent once per order.
  pgm.addConstraint(
    "email_notifications",
    "email_notifications_order_type_key",
    { unique: ["order_id", "type"] },
  );

  // The outbox relay and the redrive job look for emails that are not sent
  // and have waited a while.
  pgm.createIndex("email_notifications", "updated_at", {
    name: "email_notifications_unsent_updated_at_index",
    where: "status IN ('pending', 'sending', 'dead')",
  });
};

export const down = (pgm) => {
  pgm.dropTable("email_notifications");
};
