// An order gets a status of its own next to its payment status, since the
// assessment shows both:
//
// - status: pending (waiting for payment) -> completed (paid) or abandoned
//   (not paid within 10 minutes). A refund doesn't change it: the order was
//   completed, then refunded.
// - payment_status: pending (no attempt yet) -> processing (an attempt is
//   running) -> paid, failed (declined; the customer may try again) or
//   expired. A paid order may then go refund_pending -> refunded.
//
// orders_status_matches_payment_check keeps the two in step. An abandoned
// order may still be refunded: a charge the provider took after the order
// expired (it was down, and the attempt was retried later) is given back.

const STATUS_CHECK = `
  (status = 'pending'
    AND payment_status IN ('pending', 'processing', 'failed'))
  OR (status = 'completed'
    AND payment_status IN ('paid', 'refund_pending', 'refunded'))
  OR (status = 'abandoned'
    AND payment_status IN ('expired', 'refund_pending', 'refunded'))
`;

export const up = (pgm) => {
  pgm.dropConstraint("orders", "orders_payment_status_check");
  pgm.addConstraint("orders", "orders_payment_status_check", {
    check: `payment_status IN ('pending', 'processing', 'paid', 'failed',
      'expired', 'refund_pending', 'refunded')`,
  });

  pgm.addColumn("orders", {
    status: {
      type: "varchar(20)",
      notNull: true,
      default: "pending",
      check: "status IN ('pending', 'completed', 'abandoned')",
    },
  });

  pgm.sql(`
    UPDATE orders
    SET status = CASE
      WHEN payment_status IN ('paid', 'refunded') THEN 'completed'
      WHEN payment_status = 'expired' THEN 'abandoned'
      ELSE 'pending'
    END
  `);

  pgm.addConstraint("orders", "orders_status_matches_payment_check", {
    check: STATUS_CHECK,
  });

  // The expiry job looks for orders still waiting for payment; with
  // processing and failed, those are no longer only payment_status 'pending'.
  pgm.dropIndex("orders", "expires_at", {
    name: "orders_pending_expires_at_index",
  });
  pgm.createIndex("orders", "expires_at", {
    name: "orders_pending_expires_at_index",
    where: "status = 'pending'",
  });
};

export const down = (pgm) => {
  pgm.dropIndex("orders", "expires_at", {
    name: "orders_pending_expires_at_index",
  });
  pgm.createIndex("orders", "expires_at", {
    name: "orders_pending_expires_at_index",
    where: "payment_status = 'pending'",
  });

  pgm.dropConstraint("orders", "orders_status_matches_payment_check");
  pgm.dropColumn("orders", "status");

  // Back to the four statuses there were: an attempt that was running or
  // failed leaves the order waiting, and a refund that hadn't finished
  // leaves it paid.
  pgm.sql(`
    UPDATE orders
    SET payment_status = CASE payment_status
      WHEN 'processing' THEN 'pending'
      WHEN 'failed' THEN 'pending'
      WHEN 'refund_pending' THEN 'paid'
      ELSE payment_status
    END
  `);

  pgm.dropConstraint("orders", "orders_payment_status_check");
  pgm.addConstraint("orders", "orders_payment_status_check", {
    check: "payment_status IN ('pending', 'paid', 'expired', 'refunded')",
  });
};
