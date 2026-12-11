// Fills the database with a medium-sized shop, for the production-like
// environment (docker compose --profile production):
//   node dist/scripts/seedShop.js        (built / Docker)
//   npm run db:seed:shop                 (development)
// Run it after the regular seed: the example customers and products stay
// as they are, so they can be used by hand, and generated ones are added
// next to them, with a past of settled orders.
//
// It runs once: if generated customers already exist, it does nothing. The
// same run always produces the same shop, apart from ids and dates, which
// are worked out from now.
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";

import { createConfig } from "../config/config.js";
import { createEnv } from "../config/env.js";
import { createLogger } from "../infrastructure/createLogger.js";
import { createDatabase } from "../infrastructure/database/database.js";

const CUSTOMERS = 1_000;
const PRODUCTS = 500;
const COUPONS_PER_CUSTOMER = 2;
const ORDERS = 20_000;
// Orders are spread over this many days before now.
const HISTORY_DAYS = 180;
const ROWS_PER_INSERT = 500;

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const PAYMENT_WINDOW_MS = 10 * MINUTE_MS;
const REFUND_WINDOW_MS = 14 * DAY_MS;

type Country = "GB" | "IE";
type Currency = "GBP" | "EUR";
type Category = "furniture" | "electronics" | null;

const VAT_RATES: Record<Country, number> = { GB: 20, IE: 23 };

// A small, fast random number generator with a fixed seed (mulberry32), so
// every run builds the same shop.
const createRandom = (seed: number) => {
  let state = seed;

  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };

  return {
    next,
    int: (min: number, max: number) =>
      min + Math.floor(next() * (max - min + 1)),
    pick: <T>(items: readonly T[]): T =>
      items[Math.floor(next() * items.length)]!,
    chance: (probability: number) => next() < probability,
  };
};

const random = createRandom(20_261_211);

/** Like the backend: `percent` of `amount`, half a minor unit rounded up. */
const percentOf = (amountMinor: number, percent: number) =>
  Math.floor((amountMinor * percent * 100 + 5_000) / 10_000);

const pad = (value: number, length: number) =>
  String(value).padStart(length, "0");

// --- Customers and their coupons -----------------------------------------

const FIRST_NAMES = [
  "Amelia",
  "Ava",
  "Charlotte",
  "Chloe",
  "Ciara",
  "Daniel",
  "Emily",
  "Ethan",
  "Finn",
  "Grace",
  "Harry",
  "Isla",
  "Jack",
  "James",
  "Liam",
  "Lucy",
  "Mia",
  "Niamh",
  "Noah",
  "Oisin",
  "Olivia",
  "Oscar",
  "Saoirse",
  "Sophie",
  "Thomas",
] as const;
const LAST_NAMES = [
  "Brennan",
  "Brown",
  "Byrne",
  "Clarke",
  "Davies",
  "Doyle",
  "Evans",
  "Kelly",
  "Hughes",
  "Jones",
  "Kennedy",
  "Lynch",
  "Murphy",
  "Nolan",
  "O'Connor",
  "Patel",
  "Quinn",
  "Roberts",
  "Ryan",
  "Smith",
  "Taylor",
  "Walsh",
  "Wilson",
] as const;

type GeneratedCoupon = {
  code: string;
  expired: boolean;
  discountPercentage: number;
  category: Category;
  usedByOrderId: string | null;
};

type GeneratedCustomer = {
  id: string;
  name: string;
  email: string;
  deliveryCountry: Country;
  currency: Currency;
  coupons: GeneratedCoupon[];
  completedOrders: number;
  abandonedOrders: number;
};

const COUPON_KINDS: readonly Omit<
  GeneratedCoupon,
  "expired" | "usedByOrderId"
>[] = [
  { code: "WELCOME10", discountPercentage: 10, category: null },
  { code: "LOYAL5", discountPercentage: 5, category: null },
  { code: "SPRING15", discountPercentage: 15, category: null },
  { code: "FURNITURE15", discountPercentage: 15, category: "furniture" },
  { code: "TECH20", discountPercentage: 20, category: "electronics" },
];

const generateCustomers = (): GeneratedCustomer[] =>
  Array.from({ length: CUSTOMERS }, (_, index) => {
    const number = index + 1;
    const first = random.pick(FIRST_NAMES);
    const last = random.pick(LAST_NAMES);
    const deliveryCountry: Country = random.chance(0.6) ? "GB" : "IE";
    // Most pay in their country's currency; a few Irish customers in pounds.
    const currency: Currency =
      deliveryCountry === "GB" || random.chance(0.1) ? "GBP" : "EUR";
    const kinds = [...COUPON_KINDS]
      .sort(() => random.next() - 0.5)
      .slice(0, COUPONS_PER_CUSTOMER);

    return {
      id: `cust_g${pad(number, 5)}`,
      name: `${first} ${last}`,
      email:
        `${first}.${last.replace("'", "")}.${number}@example.com`.toLowerCase(),
      deliveryCountry,
      currency,
      coupons: kinds.map((kind) => ({
        ...kind,
        expired: random.chance(0.15),
        usedByOrderId: null,
      })),
      completedOrders: 0,
      abandonedOrders: 0,
    };
  });

// --- Products ------------------------------------------------------------

const ADJECTIVES = [
  "Oak",
  "Walnut",
  "Ash",
  "Nordic",
  "Compact",
  "Classic",
  "Modern",
  "Rustic",
  "Slim",
  "Studio",
  "Pro",
  "Smart",
  "Wireless",
  "Folding",
  "Velvet",
  "Linen",
] as const;
const NOUNS: Record<"furniture" | "electronics" | "other", readonly string[]> =
  {
    furniture: [
      "Dining Table",
      "Armchair",
      "Bookshelf",
      "Desk",
      "Sofa",
      "Bed Frame",
      "Wardrobe",
      "Side Table",
      "Office Chair",
      "Sideboard",
    ],
    electronics: [
      "Headphones",
      "Monitor",
      "Speaker",
      "Keyboard",
      "Mouse",
      "Desk Lamp",
      "Webcam",
      "Charger",
      "Router",
      "Tablet Stand",
    ],
    other: [
      "Notebook",
      "Mug",
      "Backpack",
      "Candle",
      "Throw Blanket",
      "Plant Pot",
      "Picture Frame",
      "Water Bottle",
    ],
  };

type GeneratedProduct = {
  id: string;
  name: string;
  shortDescription: string;
  inStock: number;
  allowSellingWhenOutOfStock: boolean;
  category: Category;
  priceGbpMinor: number | null;
  priceEurMinor: number | null;
};

const generateProducts = (): GeneratedProduct[] =>
  Array.from({ length: PRODUCTS }, (_, index) => {
    const roll = random.next();
    const category: Category =
      roll < 0.4 ? "furniture" : roll < 0.8 ? "electronics" : null;
    const noun = random.pick(NOUNS[category ?? "other"]);
    const name = `${random.pick(ADJECTIVES)} ${noun}`;
    const gbp =
      category === "furniture"
        ? random.int(40, 900) * 100 - 1
        : category === "electronics"
          ? random.int(10, 400) * 100 - 1
          : random.int(3, 40) * 100 - 1;
    // A few are sold in one currency only.
    const currencies = random.next();
    const soldOut = random.chance(0.05);

    return {
      id: `prod_g${pad(index + 1, 4)}`,
      name,
      shortDescription: `${name}, ${category ?? "home and gifts"}.`,
      inStock: soldOut ? 0 : random.int(5, 500),
      allowSellingWhenOutOfStock: soldOut && random.chance(0.5),
      category,
      priceGbpMinor: currencies < 0.05 ? null : gbp,
      priceEurMinor:
        currencies > 0.95 ? null : Math.round((gbp * 1.17) / 100) * 100 - 1,
    };
  });

// --- Orders --------------------------------------------------------------

type Row = Record<string, unknown>;

type GeneratedOrders = {
  orders: Row[];
  items: Row[];
  attempts: Row[];
  emails: Row[];
};

// How the generated orders ended. Pending orders are left out: with no
// one paying them they would all expire within minutes.
const OUTCOMES = [
  { outcome: "paid", weight: 0.72 },
  { outcome: "expired", weight: 0.2 },
  { outcome: "refunded", weight: 0.06 },
  // Paid, but the confirmation email couldn't be sent yet.
  { outcome: "paid-email-dead", weight: 0.02 },
] as const;

const pickOutcome = () => {
  let roll = random.next();
  for (const { outcome, weight } of OUTCOMES) {
    if (roll < weight) return outcome;
    roll -= weight;
  }
  return "paid";
};

const DECLINE_REASONS = [
  "Insufficient funds",
  "Card expired",
  "Do not honour",
  "Card reported lost",
] as const;

const generateOrders = (
  customers: GeneratedCustomer[],
  products: GeneratedProduct[],
): GeneratedOrders => {
  const result: GeneratedOrders = {
    orders: [],
    items: [],
    attempts: [],
    emails: [],
  };
  const now = Date.now();
  const priceIn = (product: GeneratedProduct, currency: Currency) =>
    currency === "GBP" ? product.priceGbpMinor : product.priceEurMinor;
  const sold = {
    GBP: products.filter((product) => product.priceGbpMinor !== null),
    EUR: products.filter((product) => product.priceEurMinor !== null),
  };

  // Oldest first, so later orders find coupons earlier ones used.
  const createdTimes = Array.from(
    { length: ORDERS },
    () => now - DAY_MS - random.next() * (HISTORY_DAYS - 1) * DAY_MS,
  ).sort((a, b) => a - b);

  for (const createdTime of createdTimes) {
    const customer = random.pick(customers);
    const orderId = randomUUID();
    const outcome = pickOutcome();
    const createdAt = new Date(createdTime);
    const vatRate = VAT_RATES[customer.deliveryCountry];

    const lineCount = random.int(1, 4);
    const chosen = new Map<string, GeneratedProduct>();
    while (chosen.size < lineCount) {
      const product = random.pick(sold[customer.currency]);
      chosen.set(product.id, product);
    }
    const lines = [...chosen.values()];

    // A coupon on about a third of orders, if the customer has a usable one.
    const coupon = random.chance(0.35)
      ? customer.coupons.find(
          (candidate) =>
            !candidate.expired &&
            candidate.usedByOrderId === null &&
            (candidate.category === null ||
              lines.some((line) => line.category === candidate.category)),
        )
      : undefined;

    const totals = { subtotal: 0, discount: 0, vat: 0, total: 0 };

    lines.forEach((product, index) => {
      const unitPrice = priceIn(product, customer.currency)!;
      const quantity = random.chance(0.8) ? 1 : random.int(2, 4);
      const subtotal = unitPrice * quantity;
      const discount =
        coupon &&
        (coupon.category === null || coupon.category === product.category)
          ? percentOf(subtotal, coupon.discountPercentage)
          : 0;
      const vat = percentOf(subtotal - discount, vatRate);
      const total = subtotal - discount + vat;

      totals.subtotal += subtotal;
      totals.discount += discount;
      totals.vat += vat;
      totals.total += total;

      result.items.push({
        order_id: orderId,
        line_number: index + 1,
        product_id: product.id,
        product_name: product.name,
        product_category: product.category,
        unit_price_minor: unitPrice,
        quantity,
        subtotal_minor: subtotal,
        discount_minor: discount,
        vat_minor: vat,
        total_minor: total,
      });
    });

    // Charges: declined ones first, then the one that paid, if any.
    let time = createdTime;
    const charge = (succeeded: boolean) => {
      time += random.int(5, 60) * 1_000;
      result.attempts.push({
        id: randomUUID(),
        order_id: orderId,
        kind: "charge",
        status: succeeded ? "succeeded" : "failed",
        amount_minor: totals.total,
        provider_reference: succeeded
          ? `sim_ch_${randomUUID().replaceAll("-", "").slice(0, 24)}`
          : null,
        failure_reason: succeeded ? null : random.pick(DECLINE_REASONS),
        attempts: 1,
        completed_at: new Date(time),
        created_at: new Date(time - 4_000),
        updated_at: new Date(time),
      });
    };

    const declines =
      outcome === "expired" ? random.int(0, 3) : random.chance(0.15) ? 1 : 0;
    for (let index = 0; index < declines; index += 1) charge(false);

    const paid = outcome !== "expired";
    let paymentStatus = "expired";
    let status = "abandoned";

    if (paid) {
      charge(true);
      const paidAt = time;
      status = "completed";
      paymentStatus = "paid";

      const emailDead = outcome === "paid-email-dead";
      result.emails.push({
        id: randomUUID(),
        order_id: orderId,
        type: "order_confirmation",
        status: emailDead ? "dead" : "sent",
        attempts: emailDead ? 5 : random.chance(0.3) ? 2 : 1,
        last_error: emailDead ? "Simulated email server failure" : null,
        dead_at: emailDead ? new Date(paidAt + 60_000) : null,
        sent_at: emailDead ? null : new Date(paidAt + 6_000),
        created_at: new Date(paidAt),
        updated_at: new Date(paidAt + 6_000),
      });

      if (outcome === "refunded") {
        const refundedAt = paidAt + random.next() * (REFUND_WINDOW_MS - DAY_MS);
        paymentStatus = "refunded";
        result.attempts.push({
          id: randomUUID(),
          order_id: orderId,
          kind: "refund",
          status: "succeeded",
          amount_minor: totals.total,
          provider_reference: `sim_re_${randomUUID().replaceAll("-", "").slice(0, 24)}`,
          failure_reason: null,
          attempts: 1,
          completed_at: new Date(refundedAt + 4_000),
          created_at: new Date(refundedAt),
          updated_at: new Date(refundedAt + 4_000),
        });
        result.emails.push({
          id: randomUUID(),
          order_id: orderId,
          type: "refund_confirmation",
          status: "sent",
          attempts: 1,
          last_error: null,
          dead_at: null,
          sent_at: new Date(refundedAt + 10_000),
          created_at: new Date(refundedAt + 4_000),
          updated_at: new Date(refundedAt + 10_000),
        });
      } else {
        customer.completedOrders += 1;
      }

      // A paid order keeps its coupon; an expired one gave it back.
      if (coupon) coupon.usedByOrderId = orderId;
    } else {
      customer.abandonedOrders += 1;
    }

    result.orders.push({
      id: orderId,
      customer_id: customer.id,
      delivery_country: customer.deliveryCountry,
      currency: customer.currency,
      vat_rate: vatRate,
      coupon_code: coupon?.code ?? null,
      subtotal_minor: totals.subtotal,
      discount_minor: totals.discount,
      vat_minor: totals.vat,
      total_minor: totals.total,
      status,
      payment_status: paymentStatus,
      expires_at: new Date(createdTime + PAYMENT_WINDOW_MS),
      created_at: createdAt,
      updated_at: new Date(Math.max(time, createdTime + PAYMENT_WINDOW_MS)),
    });
  }

  return result;
};

// --- Writing -------------------------------------------------------------

/** Inserts rows in batches of multi-row INSERTs. */
const insertRows = async (client: PoolClient, table: string, rows: Row[]) => {
  if (rows.length === 0) return;
  const columns = Object.keys(rows[0]!);

  for (let start = 0; start < rows.length; start += ROWS_PER_INSERT) {
    const batch = rows.slice(start, start + ROWS_PER_INSERT);
    const values: unknown[] = [];
    const tuples = batch.map((row) => {
      const placeholders = columns.map((column) => {
        values.push(row[column]);
        return `$${values.length}`;
      });
      return `(${placeholders.join(", ")})`;
    });

    await client.query(
      `INSERT INTO ${table} (${columns.join(", ")}) VALUES ${tuples.join(", ")}`,
      values,
    );
  }
};

const config = createConfig(createEnv());
const database = createDatabase(config.database, createLogger(config.logging));
const client = await database.connect();

try {
  const existing = await client.query(
    "SELECT 1 FROM customers WHERE id LIKE 'cust_g%' LIMIT 1",
  );

  if (existing.rowCount === 1) {
    console.log("The shop is already seeded; nothing to do.");
  } else {
    const startedAt = Date.now();
    const customers = generateCustomers();
    const products = generateProducts();
    const { orders, items, attempts, emails } = generateOrders(
      customers,
      products,
    );

    await client.query("BEGIN");

    await insertRows(
      client,
      "customers",
      customers.map((customer) => ({
        id: customer.id,
        name: customer.name,
        email: customer.email,
        delivery_country: customer.deliveryCountry,
        order_currency: customer.currency,
        completed_orders_count: customer.completedOrders,
        abandoned_orders_count: customer.abandonedOrders,
      })),
    );
    await insertRows(
      client,
      "products",
      products.map((product) => ({
        id: product.id,
        name: product.name,
        short_description: product.shortDescription,
        in_stock: product.inStock,
        allow_selling_when_out_of_stock: product.allowSellingWhenOutOfStock,
        category: product.category,
        price_gbp_minor: product.priceGbpMinor,
        price_eur_minor: product.priceEurMinor,
      })),
    );
    // Coupons go in before the orders that name them, and are marked used
    // once those orders exist.
    const coupons = customers.flatMap((customer) =>
      customer.coupons.map((coupon) => ({ customer, coupon })),
    );
    await insertRows(
      client,
      "discount_coupons",
      coupons.map(({ customer, coupon }) => ({
        id: randomUUID(),
        customer_id: customer.id,
        code: coupon.code,
        expired: coupon.expired,
        discount_percentage: coupon.discountPercentage,
        category: coupon.category,
      })),
    );
    await insertRows(client, "orders", orders);
    await insertRows(client, "order_items", items);
    await insertRows(client, "payment_attempts", attempts);
    await insertRows(client, "email_notifications", emails);

    const used = coupons.filter(({ coupon }) => coupon.usedByOrderId);
    for (let start = 0; start < used.length; start += ROWS_PER_INSERT) {
      const batch = used.slice(start, start + ROWS_PER_INSERT);
      await client.query(
        `
          UPDATE discount_coupons AS coupon
          SET used_by_order_id = used.order_id
          FROM unnest($1::text[], $2::text[], $3::uuid[])
            AS used(customer_id, code, order_id)
          WHERE coupon.customer_id = used.customer_id
            AND coupon.code = used.code
        `,
        [
          batch.map(({ customer }) => customer.id),
          batch.map(({ coupon }) => coupon.code),
          batch.map(({ coupon }) => coupon.usedByOrderId),
        ],
      );
    }

    await client.query("COMMIT");
    await client.query("ANALYZE");

    console.log(
      `Seeded ${customers.length} customers, ${coupons.length} coupons, ` +
        `${products.length} products and ${orders.length} orders ` +
        `(${items.length} items, ${attempts.length} payment attempts, ` +
        `${emails.length} emails) in ${((Date.now() - startedAt) / 1000).toFixed(1)} s.`,
    );
  }
} catch (error) {
  await client.query("ROLLBACK").catch(() => undefined);
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  client.release();
  await database.close();
}
