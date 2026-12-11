import type { EmailStatus } from "../emails/emails.types.js";
import type { PaymentAttempt } from "../payments/payments.types.js";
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

// How they change, and which go together: see the add-order-status
// migration.
export const ORDER_STATUSES = ["pending", "completed", "abandoned"] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_STATUSES = [
  "pending",
  "processing",
  "paid",
  "failed",
  "expired",
  "refund_pending",
  "refunded",
] as const;

export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export type Order = PricedOrder & {
  id: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  // When it stops waiting for payment, if still unpaid.
  expiresAt: Date;
  createdAt: Date;
  // Every try to charge or refund it, oldest first.
  payments: PaymentAttempt[];
  // The email sent once it is paid; null until then.
  confirmationEmail: ConfirmationEmail | null;
  // The email sent once it is refunded; null until then.
  refundEmail: ConfirmationEmail | null;
};

export type ConfirmationEmail = {
  status: EmailStatus;
  sentAt: Date | null;
};

// What deciding whether an order may be paid for needs.
export type OrderPaymentState = Pick<
  Order,
  "id" | "status" | "paymentStatus" | "totalMinor" | "expiresAt"
>;

export type OrdersListQuery = {
  // 1-based.
  page: number;
  pageSize: number;
  // Part of the customer's email, lowercased.
  customer?: string | undefined;
  status?: OrderStatus | undefined;
  paymentStatus?: PaymentStatus | undefined;
};

// An order as the list shows it: how many items, not which.
export type OrderListItem = {
  id: string;
  customerEmail: string;
  currency: Currency;
  couponCode: string | null;
  // Units of every product together.
  itemCount: number;
  discountMinor: number;
  totalMinor: number;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  expiresAt: Date;
  createdAt: Date;
};

export type OrdersPage = {
  items: OrderListItem[];
  // Every order the filters match, on all pages.
  totalItems: number;
};
