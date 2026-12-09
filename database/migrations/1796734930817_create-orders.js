// Orders and their items. An order copies what it was priced with (names,
// prices, VAT rate, coupon), so it reads the same after the catalogue or
// the customer changes.

const CATEGORY_CHECK = "IN ('furniture', 'electronics')";

// Amounts are in minor units (pence, cents) of the order's currency.
// total = subtotal - discount + vat.
const amountColumns = () =>
  Object.fromEntries(
    ["subtotal_minor", "discount_minor", "vat_minor", "total_minor"].map(
      (name) => [
        name,
        { type: "integer", notNull: true, check: `${name} >= 0` },
      ],
    ),
  );

export const up = (pgm) => {
  pgm.createTable("orders", {
    id: { type: "uuid", primaryKey: true },
    customer_id: { type: "text", notNull: true, references: "customers" },
    customer_email: { type: "varchar(254)", notNull: true },
    delivery_country: {
      type: "varchar(2)",
      notNull: true,
      check: "delivery_country IN ('GB', 'IE')",
    },
    currency: {
      type: "varchar(3)",
      notNull: true,
      check: "currency IN ('GBP', 'EUR')",
    },
    // The delivery country's standard rate when the order was placed.
    vat_rate: {
      type: "numeric(5,2)",
      notNull: true,
      check: "vat_rate >= 0 AND vat_rate <= 100",
    },
    // The coupon as it was applied; all null without one.
    coupon_code: { type: "text" },
    coupon_discount_percentage: {
      type: "numeric(5,2)",
      check:
        "coupon_discount_percentage > 0 AND coupon_discount_percentage <= 100",
    },
    coupon_category: {
      type: "varchar(20)",
      check: `coupon_category ${CATEGORY_CHECK}`,
    },
    ...amountColumns(),
    payment_status: {
      type: "varchar(20)",
      notNull: true,
      default: "pending",
      check: "payment_status IN ('pending', 'paid', 'expired', 'refunded')",
    },
    // When an unpaid order stops waiting for payment (10 minutes after it
    // was placed).
    expires_at: { type: "timestamptz", notNull: true },
    // Sent by the client with each attempt to place one order, so a retry
    // (double click, lost response) returns the order instead of placing a
    // second one.
    idempotency_key: { type: "uuid", unique: true },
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

  pgm.addConstraint("orders", "orders_total_check", {
    check: "total_minor = subtotal_minor - discount_minor + vat_minor",
  });

  pgm.createIndex("orders", "customer_id");
  pgm.createIndex("orders", "created_at");
  // Lets the expiry job find unpaid orders past their time without scanning
  // every order.
  pgm.createIndex("orders", "expires_at", {
    name: "orders_pending_expires_at_index",
    where: "payment_status = 'pending'",
  });

  pgm.createTable("order_items", {
    order_id: {
      type: "uuid",
      notNull: true,
      references: "orders",
      onDelete: "CASCADE",
    },
    // Keeps the items in the order the customer added them.
    line_number: { type: "smallint", notNull: true, check: "line_number > 0" },
    product_id: { type: "text", notNull: true, references: "products" },
    product_name: { type: "text", notNull: true },
    product_category: {
      type: "varchar(20)",
      check: `product_category ${CATEGORY_CHECK}`,
    },
    unit_price_minor: {
      type: "integer",
      notNull: true,
      check: "unit_price_minor >= 0",
    },
    quantity: { type: "integer", notNull: true, check: "quantity > 0" },
    ...amountColumns(),
  });

  pgm.addConstraint("order_items", "order_items_pkey", {
    primaryKey: ["order_id", "line_number"],
  });
  pgm.addConstraint("order_items", "order_items_order_product_key", {
    unique: ["order_id", "product_id"],
  });
  pgm.createIndex("order_items", "product_id");

  // A coupon is used up by the order it was applied to.
  pgm.addColumn("discount_coupons", {
    used_by_order_id: {
      type: "uuid",
      references: "orders",
      onDelete: "SET NULL",
    },
  });
};

export const down = (pgm) => {
  pgm.dropColumn("discount_coupons", "used_by_order_id");
  pgm.dropTable("order_items");
  pgm.dropTable("orders");
};
