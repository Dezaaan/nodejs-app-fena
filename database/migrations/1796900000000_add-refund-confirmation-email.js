// A refunded order's customer gets a second email, the refund
// confirmation, saved in the transaction that records the refund. Each
// order still gets each type of email once.

export const up = (pgm) => {
  pgm.dropConstraint("email_notifications", "email_notifications_type_check");
  pgm.addConstraint("email_notifications", "email_notifications_type_check", {
    check: "type IN ('order_confirmation', 'refund_confirmation')",
  });
};

export const down = (pgm) => {
  pgm.sql("DELETE FROM email_notifications WHERE type = 'refund_confirmation'");
  pgm.dropConstraint("email_notifications", "email_notifications_type_check");
  pgm.addConstraint("email_notifications", "email_notifications_type_check", {
    check: "type IN ('order_confirmation')",
  });
};
