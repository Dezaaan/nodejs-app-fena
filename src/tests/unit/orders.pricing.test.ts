import { describe, expect, it } from "vitest";

import type { AppError } from "../../shared/errors/AppError.js";
import { percentOf, priceOrder } from "../../features/orders/orders.pricing.js";
import type {
  Coupon,
  Customer,
  OrderableProduct,
} from "../../features/orders/orders.types.js";

const oliver: Customer = {
  id: "cust_001",
  email: "oliver.bennett@example.com",
  deliveryCountry: "GB",
  orderCurrency: "GBP",
};

// Delivers to Ireland, pays in pounds.
const sean: Customer = {
  id: "cust_004",
  email: "sean.obrien@example.com",
  deliveryCountry: "IE",
  orderCurrency: "GBP",
};

const product = (
  overrides: Partial<OrderableProduct> & { id: string },
): OrderableProduct => ({
  name: overrides.id,
  inStock: 10,
  allowSellingWhenOutOfStock: false,
  category: null,
  priceGbpMinor: 1000,
  priceEurMinor: 1200,
  ...overrides,
});

const table = product({
  id: "table",
  category: "furniture",
  priceGbpMinor: 49900,
});
const lamp = product({ id: "lamp", priceGbpMinor: 2999 });
const speaker = product({
  id: "speaker",
  category: "electronics",
  priceGbpMinor: null,
  priceEurMinor: 6999,
});

const coupon = (overrides: Partial<Coupon> = {}): Coupon => ({
  id: "coupon",
  code: "WELCOME10",
  expired: false,
  discountBasisPoints: 1000,
  category: null,
  usedByOrderId: null,
  ...overrides,
});

const price = ({
  customer = oliver,
  items = [{ productId: "lamp", quantity: 1 }],
  products = [table, lamp, speaker],
  couponCode,
  couponFound = null,
}: {
  customer?: Customer;
  items?: { productId: string; quantity: number }[];
  products?: OrderableProduct[];
  couponCode?: string;
  couponFound?: Coupon | null;
} = {}) =>
  priceOrder({ customer, items, products, couponCode, coupon: couponFound });

/** The code and details the pricing fails with. */
const failure = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    const { code, details } = error as AppError;
    return { code, details };
  }
  throw new Error("Expected pricing to fail");
};

describe("percentOf", () => {
  it("rounds half a minor unit up", () => {
    expect(percentOf(5998, 1000)).toBe(600); // 599.8
    expect(percentOf(5, 1000)).toBe(1); // 0.5
    expect(percentOf(4, 1000)).toBe(0); // 0.4
    expect(percentOf(2999, 2300)).toBe(690); // 689.77
  });
});

describe("priceOrder", () => {
  it("charges the delivery country's VAT on each line", () => {
    const order = price({
      items: [
        { productId: "table", quantity: 1 },
        { productId: "lamp", quantity: 2 },
      ],
    });

    expect(order).toMatchObject({
      currency: "GBP",
      vatBasisPoints: 2000,
      coupon: null,
      subtotalMinor: 55898,
      discountMinor: 0,
      vatMinor: 11180,
      totalMinor: 67078,
    });
    expect(order.lines[1]).toEqual({
      productId: "lamp",
      productName: "lamp",
      productCategory: null,
      unitPriceMinor: 2999,
      quantity: 2,
      subtotalMinor: 5998,
      discountMinor: 0,
      vatMinor: 1200,
      totalMinor: 7198,
    });
  });

  it("uses Irish VAT for Ireland, in the customer's own currency", () => {
    const order = price({ customer: sean });

    expect(order).toMatchObject({
      deliveryCountry: "IE",
      currency: "GBP",
      vatBasisPoints: 2300,
      subtotalMinor: 2999,
      vatMinor: 690,
      totalMinor: 3689,
    });
  });

  it("discounts every line with a coupon for the whole order, before VAT", () => {
    const order = price({
      items: [
        { productId: "table", quantity: 1 },
        { productId: "lamp", quantity: 2 },
      ],
      couponCode: "WELCOME10",
      couponFound: coupon(),
    });

    expect(order.lines.map((line) => line.discountMinor)).toEqual([4990, 600]);
    expect(order).toMatchObject({
      coupon: { code: "WELCOME10", discountBasisPoints: 1000, category: null },
      subtotalMinor: 55898,
      discountMinor: 5590,
      vatMinor: 10062, // 20% of 44910 and of 5398, each rounded
      totalMinor: 60370,
    });
  });

  it("discounts only the coupon's category", () => {
    const order = price({
      items: [
        { productId: "table", quantity: 1 },
        { productId: "lamp", quantity: 1 },
      ],
      couponCode: "FURNITURE15",
      couponFound: coupon({ discountBasisPoints: 1500, category: "furniture" }),
    });

    expect(order.lines.map((line) => line.discountMinor)).toEqual([7485, 0]);
  });

  it("keeps the totals equal to the sum of the lines", () => {
    const order = price({
      items: [
        { productId: "table", quantity: 3 },
        { productId: "lamp", quantity: 7 },
      ],
      couponCode: "ODD",
      couponFound: coupon({ discountBasisPoints: 1250 }),
    });

    const sum = (key: "subtotalMinor" | "discountMinor" | "vatMinor") =>
      order.lines.reduce((total, line) => total + line[key], 0);

    expect(order.discountMinor).toBe(sum("discountMinor"));
    expect(order.vatMinor).toBe(sum("vatMinor"));
    expect(order.totalMinor).toBe(
      sum("subtotalMinor") - sum("discountMinor") + sum("vatMinor"),
    );
  });

  it("rejects products that no longer exist", () => {
    expect(
      failure(() => price({ items: [{ productId: "gone", quantity: 1 }] })),
    ).toEqual({ code: "PRODUCT_NOT_FOUND", details: { productIds: ["gone"] } });
  });

  it("rejects products not sold in the customer's currency", () => {
    expect(
      failure(() => price({ items: [{ productId: "speaker", quantity: 1 }] })),
    ).toEqual({
      code: "PRODUCT_NOT_SOLD_IN_CURRENCY",
      details: { productIds: ["speaker"], currency: "GBP" },
    });
  });

  it("rejects more than the stock, and says how many are left", () => {
    expect(
      failure(() =>
        price({
          items: [{ productId: "few", quantity: 3 }],
          products: [product({ id: "few", inStock: 2 })],
        }),
      ),
    ).toEqual({
      code: "INSUFFICIENT_STOCK",
      details: { products: [{ productId: "few", available: 2 }] },
    });
  });

  it("sells past the stock when the product allows it", () => {
    const order = price({
      items: [{ productId: "sofa", quantity: 5 }],
      products: [
        product({ id: "sofa", inStock: -3, allowSellingWhenOutOfStock: true }),
      ],
    });

    expect(order.lines[0]!.quantity).toBe(5);
  });

  it.each([
    ["not this customer's", null, "COUPON_NOT_FOUND"],
    ["expired", coupon({ expired: true }), "COUPON_EXPIRED"],
    [
      "already used",
      coupon({ usedByOrderId: "another-order" }),
      "COUPON_ALREADY_USED",
    ],
    [
      "for a category the order doesn't have",
      coupon({ category: "electronics" }),
      "COUPON_NOT_APPLICABLE",
    ],
  ])("rejects a coupon that is %s", (_label, found, code) => {
    expect(
      failure(() => price({ couponCode: "CODE", couponFound: found })).code,
    ).toBe(code);
  });
});
