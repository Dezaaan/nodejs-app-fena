// Loads the initial customers, coupons and products:
//   npm run db:seed                  (development)
//   node dist/scripts/seed.js        (built / Docker)
// Only adds rows that are missing, so it is safe to run again: stock, order
// counters and coupons already changed by orders are left as they are.
import { randomUUID } from "node:crypto";

import { createConfig } from "../config/config.js";
import { createEnv } from "../config/env.js";
import { createDatabase } from "../infrastructure/database/database.js";
import { createLogger } from "../infrastructure/createLogger.js";
import { customers, products } from "./seed/seedData.js";

const config = createConfig(createEnv());
const database = createDatabase(config.database, createLogger(config.logging));

const client = await database.connect();

try {
  await client.query("BEGIN");

  let customersAdded = 0;
  let couponsAdded = 0;
  let productsAdded = 0;

  for (const customer of customers) {
    const result = await client.query(
      `
        INSERT INTO customers (
          id, name, email, delivery_country, order_currency,
          completed_orders_count, abandoned_orders_count
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (id) DO NOTHING
      `,
      [
        customer.id,
        customer.name,
        customer.email.toLowerCase(),
        customer.deliveryCountry,
        customer.orderCurrency,
        customer.completedOrdersCount,
        customer.abandonedOrdersCount,
      ],
    );
    customersAdded += result.rowCount ?? 0;

    for (const coupon of customer.discountCoupons) {
      const couponResult = await client.query(
        `
          INSERT INTO discount_coupons (
            id, customer_id, code, expired, discount_percentage, category
          )
          VALUES ($1, $2, $3, $4, $5, $6)
          ON CONFLICT (customer_id, code) DO NOTHING
        `,
        [
          randomUUID(),
          customer.id,
          coupon.code,
          coupon.expired,
          coupon.discountPercentage,
          coupon.category,
        ],
      );
      couponsAdded += couponResult.rowCount ?? 0;
    }
  }

  for (const product of products) {
    const result = await client.query(
      `
        INSERT INTO products (
          id, name, short_description, in_stock,
          allow_selling_when_out_of_stock, category,
          price_gbp_minor, price_eur_minor
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        ON CONFLICT (id) DO NOTHING
      `,
      [
        product.id,
        product.name,
        product.shortDescription,
        product.inStock,
        product.allowSellingWhenOutOfStock,
        product.category,
        product.priceList.gbpMinor ?? null,
        product.priceList.eurMinor ?? null,
      ],
    );
    productsAdded += result.rowCount ?? 0;
  }

  await client.query("COMMIT");

  console.log(
    `Seeded ${customersAdded} customers, ${couponsAdded} coupons and ` +
      `${productsAdded} products (rows that already existed were kept).`,
  );
} catch (error) {
  await client.query("ROLLBACK");

  console.error(error instanceof Error ? error.message : error);

  process.exitCode = 1;
} finally {
  client.release();

  await database.close();
}
