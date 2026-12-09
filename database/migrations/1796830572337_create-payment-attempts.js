// Every try to charge an order or refund it. A row is both the record of the
// attempt and the outbox for the payments queue: it is written in the same
// transaction as the change that asks for it, so the job can always be
// queued again from here if adding it to the queue failed.
//
// status:
// - requested: waiting for a payments worker (or to be queued again);
// - processing: a worker has claimed it and is asking the provider;
// - succeeded, failed: the provider's answer. failed is a decline, a
//   result: it is never retried, the customer may try again instead;
// - dead: the provider couldn't be reached on any retry. The redrive job
//   puts it back to requested once the provider is up again.
//
// The row's id is also the job id and the provider's idempotency key, so
// queueing it twice or asking the provider twice charges once.

export const up = (pgm) => {
  pgm.createTable("payment_attempts", {
    id: { type: "uuid", primaryKey: true },
    // Payments are kept as long as their order; an order with payments
    // can't be deleted.
    order_id: { type: "uuid", notNull: true, references: "orders" },
    kind: {
      type: "varchar(10)",
      notNull: true,
      check: "kind IN ('charge', 'refund')",
    },
    status: {
      type: "varchar(20)",
      notNull: true,
      default: "requested",
      check:
        "status IN ('requested', 'processing', 'succeeded', 'failed', 'dead')",
    },
    // In minor units of the order's currency. Zero when a coupon took off
    // the whole price.
    amount_minor: {
      type: "integer",
      notNull: true,
      check: "amount_minor >= 0",
    },
    // The provider's id for a charge that went through; a refund names it.
    provider_reference: { type: "text" },
    // Why the provider declined, as the customer is told.
    failure_reason: { type: "text" },
    // Tries of the current job, and how many times a dead attempt was put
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
    // The last technical error (provider unreachable, timeout), for people.
    last_error: { type: "text" },
    dead_at: { type: "timestamptz" },
    // When the provider answered.
    completed_at: { type: "timestamptz" },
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

  pgm.addConstraint("payment_attempts", "payment_attempts_succeeded_check", {
    check: "status <> 'succeeded' OR provider_reference IS NOT NULL",
  });
  pgm.addConstraint("payment_attempts", "payment_attempts_failed_check", {
    check: "(status = 'failed') = (failure_reason IS NOT NULL)",
  });
  pgm.addConstraint("payment_attempts", "payment_attempts_completed_check", {
    check: "(status IN ('succeeded', 'failed')) = (completed_at IS NOT NULL)",
  });
  pgm.addConstraint("payment_attempts", "payment_attempts_dead_check", {
    check: "status <> 'dead' OR dead_at IS NOT NULL",
  });

  // One attempt at a time per order: a second Pay (or a refund) waits until
  // the first has an answer. A dead attempt counts as open, since the
  // provider may still have charged.
  pgm.createIndex("payment_attempts", "order_id", {
    name: "payment_attempts_one_open_per_order_index",
    unique: true,
    where: "status IN ('requested', 'processing', 'dead')",
  });
  // An order is paid once and refunded once (refunds are full).
  pgm.createIndex("payment_attempts", "order_id", {
    name: "payment_attempts_one_charge_per_order_index",
    unique: true,
    where: "kind = 'charge' AND status = 'succeeded'",
  });
  pgm.createIndex("payment_attempts", "order_id", {
    name: "payment_attempts_one_refund_per_order_index",
    unique: true,
    where: "kind = 'refund' AND status <> 'failed'",
  });

  // An order's attempts, oldest first, for its page.
  pgm.createIndex("payment_attempts", ["order_id", "created_at"]);
  // The outbox relay and the redrive job look for open attempts that have
  // waited a while.
  pgm.createIndex("payment_attempts", "updated_at", {
    name: "payment_attempts_open_updated_at_index",
    where: "status IN ('requested', 'processing', 'dead')",
  });
};

export const down = (pgm) => {
  pgm.dropTable("payment_attempts");
};
