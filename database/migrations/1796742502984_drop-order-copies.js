// Orders stop copying what other tables already hold:
// - the customer's email, which is read from customers;
// - the coupon's percentage and category, which are read from the coupon.
//   Coupons are never edited, so they read the same as when it was used.
//
// The coupon is the customer's own: (customer_id, coupon_code) points at
// discount_coupons, so an order can't name a coupon it doesn't have.

export const up = (pgm) => {
  pgm.dropColumns("orders", [
    "customer_email",
    "coupon_discount_percentage",
    "coupon_category",
  ]);

  pgm.addConstraint("orders", "orders_coupon_fkey", {
    foreignKeys: {
      columns: ["customer_id", "coupon_code"],
      references: "discount_coupons(customer_id, code)",
    },
  });
};

export const down = (pgm) => {
  pgm.dropConstraint("orders", "orders_coupon_fkey");

  pgm.addColumns("orders", {
    customer_email: { type: "varchar(254)" },
    coupon_discount_percentage: {
      type: "numeric(5,2)",
      check:
        "coupon_discount_percentage > 0 AND coupon_discount_percentage <= 100",
    },
    coupon_category: {
      type: "varchar(20)",
      check: "coupon_category IN ('furniture', 'electronics')",
    },
  });

  pgm.sql(`
    UPDATE orders
    SET customer_email = customers.email
    FROM customers
    WHERE customers.id = orders.customer_id
  `);
  pgm.sql(`
    UPDATE orders
    SET coupon_discount_percentage = coupon.discount_percentage,
      coupon_category = coupon.category
    FROM discount_coupons AS coupon
    WHERE coupon.customer_id = orders.customer_id
      AND coupon.code = orders.coupon_code
  `);

  pgm.alterColumn("orders", "customer_email", { notNull: true });
};
