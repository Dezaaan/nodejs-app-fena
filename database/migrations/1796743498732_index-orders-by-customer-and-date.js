// The orders list shows one customer's orders newest first: this index
// finds them already in that order. It replaces the index on customer_id
// alone, which it covers.

export const up = (pgm) => {
  pgm.dropIndex("orders", "customer_id");
  pgm.createIndex("orders", ["customer_id", "created_at"]);
};

export const down = (pgm) => {
  pgm.dropIndex("orders", ["customer_id", "created_at"]);
  pgm.createIndex("orders", "customer_id");
};
