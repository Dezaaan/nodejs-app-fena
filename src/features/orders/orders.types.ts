import type { Product, ProductCategory } from "../products/products.types.js";

export type Country = "GB" | "IE";

export type Currency = "GBP" | "EUR";

// The customer, as the existing customer management system defines them.
export type Customer = {
  id: string;
  email: string;
  deliveryCountry: Country;
  // May differ from the delivery country's currency.
  orderCurrency: Currency;
};

// One of a customer's coupons. Percentages are kept in basis points
// (1000 = 10%), so prices are worked out in whole numbers.
export type Coupon = {
  id: string;
  code: string;
  expired: boolean;
  discountBasisPoints: number;
  // Null: applies to every product in the order.
  category: ProductCategory | null;
  // The order that used it up; null while it is still free.
  usedByOrderId: string | null;
};

// What pricing needs to know about a product.
export type OrderableProduct = Pick<
  Product,
  | "id"
  | "name"
  | "inStock"
  | "allowSellingWhenOutOfStock"
  | "category"
  | "priceGbpMinor"
  | "priceEurMinor"
>;

export type OrderItemInput = {
  productId: string;
  quantity: number;
};

export type OrderInput = {
  email: string;
  items: OrderItemInput[];
  couponCode?: string | undefined;
};

// The coupon as it was applied to an order.
export type AppliedCoupon = {
  code: string;
  discountBasisPoints: number;
  category: ProductCategory | null;
};

// Minor units (pence, cents) of the order's currency.
// totalMinor = subtotalMinor - discountMinor + vatMinor.
export type Amounts = {
  subtotalMinor: number;
  discountMinor: number;
  vatMinor: number;
  totalMinor: number;
};

export type OrderLine = Amounts & {
  productId: string;
  productName: string;
  productCategory: ProductCategory | null;
  unitPriceMinor: number;
  quantity: number;
};

// An order worked out but not placed: what the customer reviews.
export type PricedOrder = Amounts & {
  customerId: string;
  customerEmail: string;
  deliveryCountry: Country;
  currency: Currency;
  vatBasisPoints: number;
  coupon: AppliedCoupon | null;
  lines: OrderLine[];
};

export type PaymentStatus = "pending" | "paid" | "expired" | "refunded";

export type Order = PricedOrder & {
  id: string;
  paymentStatus: PaymentStatus;
  // When it stops waiting for payment, if still unpaid.
  expiresAt: Date;
  createdAt: Date;
};
