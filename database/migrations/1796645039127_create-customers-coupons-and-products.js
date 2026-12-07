// Customers and products come from the existing customer and product
// management system and are loaded by the seed script. The Orders module
// reads them, updates stock and order counters, and marks coupons as used.

const CATEGORY_CHECK = "category IN ('furniture', 'electronics')";

const timestamps = (pgm) => ({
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

export const up = (pgm) => {
  pgm.createTable("customers", {
    // IDs from the existing system are strings, so they are kept as they are.
    id: { type: "text", primaryKey: true },
    name: { type: "text", notNull: true },
    // Orders find the customer by email. Storing it lowercased makes that
    // lookup, and uniqueness, case-insensitive.
    email: {
      type: "varchar(254)",
      notNull: true,
      unique: true,
      check: "email = lower(email)",
    },
    delivery_country: {
      type: "varchar(2)",
      notNull: true,
      check: "delivery_country IN ('GB', 'IE')",
    },
    order_currency: {
      type: "varchar(3)",
      notNull: true,
      check: "order_currency IN ('GBP', 'EUR')",
    },
    // Counted from the existing system's history, which has no orders here,
    // so they are stored rather than derived from the orders table.
    completed_orders_count: {
      type: "integer",
      notNull: true,
      default: 0,
      check: "completed_orders_count >= 0",
    },
    abandoned_orders_count: {
      type: "integer",
      notNull: true,
      default: 0,
      check: "abandoned_orders_count >= 0",
    },
    ...timestamps(pgm),
  });

  pgm.createTable("discount_coupons", {
    // The existing data has no coupon IDs; the seed script assigns them.
    id: { type: "uuid", primaryKey: true },
    customer_id: {
      type: "text",
      notNull: true,
      references: "customers",
      onDelete: "CASCADE",
    },
    code: { type: "text", notNull: true, check: "code <> ''" },
    expired: { type: "boolean", notNull: true, default: false },
    discount_percentage: {
      type: "numeric(5,2)",
      notNull: true,
      check: "discount_percentage > 0 AND discount_percentage <= 100",
    },
    // Null means the coupon applies to every product in the order.
    category: { type: "varchar(20)", check: CATEGORY_CHECK },
    ...timestamps(pgm),
  });

  // Coupons belong to a customer, so two customers may hold the same code.
  // Also serves lookups of a customer's coupons.
  pgm.addConstraint("discount_coupons", "discount_coupons_customer_code_key", {
    unique: ["customer_id", "code"],
  });

  pgm.createTable("products", {
    id: { type: "text", primaryKey: true },
    name: { type: "text", notNull: true },
    short_description: { type: "text", notNull: true },
    // Goes below 0 only for products sold while out of stock: -3 means
    // 3 units were ordered that are not in stock.
    in_stock: { type: "integer", notNull: true, default: 0 },
    allow_selling_when_out_of_stock: {
      type: "boolean",
      notNull: true,
      default: false,
    },
    category: { type: "varchar(20)", check: CATEGORY_CHECK },
    // Prices exclude VAT and are in minor units (pence, cents). Null means
    // the product is not sold in that currency.
    price_gbp_minor: { type: "integer", check: "price_gbp_minor >= 0" },
    price_eur_minor: { type: "integer", check: "price_eur_minor >= 0" },
    ...timestamps(pgm),
  });

  pgm.addConstraint("products", "products_in_stock_check", {
    check: "in_stock >= 0 OR allow_selling_when_out_of_stock",
  });
};

export const down = (pgm) => {
  pgm.dropTable("products");
  pgm.dropTable("discount_coupons");
  pgm.dropTable("customers");
};
