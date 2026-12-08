import {
  couponAlreadyUsed,
  couponExpired,
  couponNotApplicable,
  couponNotFound,
  insufficientStock,
  productsNotFound,
  productsNotSoldInCurrency,
} from "./orders.errors.js";
import type {
  Country,
  Coupon,
  Currency,
  Customer,
  OrderableProduct,
  OrderItemInput,
  OrderLine,
  PricedOrder,
} from "./orders.types.js";

// Standard VAT rates in basis points (2000 = 20%). Every product is charged
// the standard rate of the delivery country, whatever the currency.
export const VAT_BASIS_POINTS: Record<Country, number> = {
  GB: 2000,
  IE: 2300,
};

// `basisPoints` of `amountMinor`, rounded half up to a whole minor unit.
// Integer arithmetic, so 0.5p always rounds the same way.
export const percentOf = (amountMinor: number, basisPoints: number): number =>
  Math.floor((amountMinor * basisPoints + 5_000) / 10_000);

const priceIn = (product: OrderableProduct, currency: Currency) =>
  currency === "GBP" ? product.priceGbpMinor : product.priceEurMinor;

// What may be ordered: the stock, or any amount for a product sold while
// out of stock.
const canSupply = (product: OrderableProduct, quantity: number) =>
  product.allowSellingWhenOutOfStock || product.inStock >= quantity;

type PriceOrderInput = {
  customer: Customer;
  items: OrderItemInput[];
  // The products the items name; missing ones no longer exist.
  products: OrderableProduct[];
  // The code the customer entered, and the customer's coupon with that code
  // (null when they have none).
  couponCode?: string | undefined;
  coupon: Coupon | null;
};

// Prices an order, or throws why it can't be placed.
//
// The coupon discounts each product it covers (all of them, or one
// category), and VAT is charged on what is left. Each line is rounded on
// its own, so the totals are the sums of the lines the customer sees.
export const priceOrder = ({
  customer,
  items,
  products,
  couponCode,
  coupon,
}: PriceOrderInput): PricedOrder => {
  const currency = customer.orderCurrency;
  const productsById = new Map(
    products.map((product) => [product.id, product]),
  );

  const missing = items.filter((item) => !productsById.has(item.productId));
  if (missing.length > 0) {
    throw productsNotFound(missing.map((item) => item.productId));
  }

  const lineProducts = items.map((item) => ({
    item,
    product: productsById.get(item.productId)!,
  }));

  const notSold = lineProducts.filter(
    ({ product }) => priceIn(product, currency) === null,
  );
  if (notSold.length > 0) {
    throw productsNotSoldInCurrency(
      notSold.map(({ product }) => product.id),
      currency,
    );
  }

  const short = lineProducts.filter(
    ({ item, product }) => !canSupply(product, item.quantity),
  );
  if (short.length > 0) {
    throw insufficientStock(
      short.map(({ product }) => ({
        productId: product.id,
        available: Math.max(product.inStock, 0),
      })),
    );
  }

  if (couponCode !== undefined) {
    if (!coupon) throw couponNotFound();
    if (coupon.expired) throw couponExpired();
    if (coupon.usedByOrderId !== null) throw couponAlreadyUsed();

    const { category } = coupon;
    if (
      category !== null &&
      !lineProducts.some(({ product }) => product.category === category)
    ) {
      throw couponNotApplicable(category);
    }
  }

  const appliedCoupon = couponCode !== undefined ? coupon : null;
  const vatBasisPoints = VAT_BASIS_POINTS[customer.deliveryCountry];

  const lines: OrderLine[] = lineProducts.map(({ item, product }) => {
    const unitPriceMinor = priceIn(product, currency)!;
    const subtotalMinor = unitPriceMinor * item.quantity;

    const discounted =
      appliedCoupon !== null &&
      (appliedCoupon.category === null ||
        appliedCoupon.category === product.category);
    const discountMinor = discounted
      ? percentOf(subtotalMinor, appliedCoupon.discountBasisPoints)
      : 0;

    const vatMinor = percentOf(subtotalMinor - discountMinor, vatBasisPoints);

    return {
      productId: product.id,
      productName: product.name,
      productCategory: product.category,
      unitPriceMinor,
      quantity: item.quantity,
      subtotalMinor,
      discountMinor,
      vatMinor,
      totalMinor: subtotalMinor - discountMinor + vatMinor,
    };
  });

  const sum = (pick: (line: OrderLine) => number) =>
    lines.reduce((total, line) => total + pick(line), 0);

  return {
    customerId: customer.id,
    customerEmail: customer.email,
    deliveryCountry: customer.deliveryCountry,
    currency,
    vatBasisPoints,
    coupon: appliedCoupon && {
      code: appliedCoupon.code,
      discountBasisPoints: appliedCoupon.discountBasisPoints,
      category: appliedCoupon.category,
    },
    lines,
    subtotalMinor: sum((line) => line.subtotalMinor),
    discountMinor: sum((line) => line.discountMinor),
    vatMinor: sum((line) => line.vatMinor),
    totalMinor: sum((line) => line.totalMinor),
  };
};
