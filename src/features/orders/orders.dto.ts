import type { EmailStatus } from "../emails/emails.types.js";
import type {
  PaymentAttempt,
  PaymentAttemptKind,
  PaymentAttemptStatus,
} from "../payments/payments.types.js";
import type { ProductCategory } from "../products/products.types.js";
import type { CustomerWithCoupons } from "./orders.service.js";
import type {
  Country,
  Currency,
  Order,
  OrderListItem,
  OrdersListQuery,
  OrdersPage,
  OrderStatus,
  PaymentStatus,
  PricedOrder,
} from "./orders.types.js";

// Amounts are in minor units of `currency`; percentages are plain numbers
// (20 means 20%).
type AmountsDto = {
  subtotalMinor: number;
  discountMinor: number;
  vatMinor: number;
  totalMinor: number;
};

export type OrderItemDto = AmountsDto & {
  productId: string;
  name: string;
  category: ProductCategory | null;
  unitPriceMinor: number;
  quantity: number;
};

export type OrderQuoteResponseDto = AmountsDto & {
  customer: { email: string; deliveryCountry: Country };
  currency: Currency;
  vatRate: number;
  coupon: {
    code: string;
    discountPercentage: number;
    category: ProductCategory | null;
  } | null;
  items: OrderItemDto[];
};

export type PaymentAttemptDto = {
  id: string;
  kind: PaymentAttemptKind;
  status: PaymentAttemptStatus;
  amountMinor: number;
  failureReason: string | null;
  createdAt: string;
  completedAt: string | null;
};

// pending and sending: on its way; dead: every try failed, and it waits
// to be sent again.
export type ConfirmationEmailDto = {
  status: EmailStatus;
  sentAt: string | null;
};

export type OrderResponseDto = OrderQuoteResponseDto & {
  id: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  expiresAt: string;
  createdAt: string;
  payments: PaymentAttemptDto[];
  // Null until the order is paid.
  confirmationEmail: ConfirmationEmailDto | null;
  // Null until the order is refunded.
  refundEmail: ConfirmationEmailDto | null;
  // Until when the customer may ask for a refund; null when it can't be
  // refunded (not paid, nothing charged, or refunded already).
  refundableUntil: string | null;
};

export const mapPricedOrderToDto = (
  order: PricedOrder,
): OrderQuoteResponseDto => ({
  customer: {
    email: order.customerEmail,
    deliveryCountry: order.deliveryCountry,
  },
  currency: order.currency,
  vatRate: order.vatBasisPoints / 100,
  coupon: order.coupon && {
    code: order.coupon.code,
    discountPercentage: order.coupon.discountBasisPoints / 100,
    category: order.coupon.category,
  },
  items: order.lines.map((line) => ({
    productId: line.productId,
    name: line.productName,
    category: line.productCategory,
    unitPriceMinor: line.unitPriceMinor,
    quantity: line.quantity,
    subtotalMinor: line.subtotalMinor,
    discountMinor: line.discountMinor,
    vatMinor: line.vatMinor,
    totalMinor: line.totalMinor,
  })),
  subtotalMinor: order.subtotalMinor,
  discountMinor: order.discountMinor,
  vatMinor: order.vatMinor,
  totalMinor: order.totalMinor,
});

const mapPaymentAttemptToDto = (
  attempt: PaymentAttempt,
): PaymentAttemptDto => ({
  id: attempt.id,
  kind: attempt.kind,
  status: attempt.status,
  amountMinor: attempt.amountMinor,
  failureReason: attempt.failureReason,
  createdAt: attempt.createdAt.toISOString(),
  completedAt: attempt.completedAt?.toISOString() ?? null,
});

// The refund window opens when the charge went through.
const refundableUntil = (order: Order, refundWindowMs: number) => {
  const charge = order.payments.find(
    (attempt) => attempt.kind === "charge" && attempt.status === "succeeded",
  );

  return order.paymentStatus === "paid" && charge?.completedAt
    ? new Date(charge.completedAt.getTime() + refundWindowMs).toISOString()
    : null;
};

export const mapOrderToDto = (
  order: Order,
  refundWindowMs: number,
): OrderResponseDto => ({
  id: order.id,
  status: order.status,
  paymentStatus: order.paymentStatus,
  expiresAt: order.expiresAt.toISOString(),
  createdAt: order.createdAt.toISOString(),
  ...mapPricedOrderToDto(order),
  payments: order.payments.map(mapPaymentAttemptToDto),
  confirmationEmail: order.confirmationEmail && {
    status: order.confirmationEmail.status,
    sentAt: order.confirmationEmail.sentAt?.toISOString() ?? null,
  },
  refundEmail: order.refundEmail && {
    status: order.refundEmail.status,
    sentAt: order.refundEmail.sentAt?.toISOString() ?? null,
  },
  refundableUntil: refundableUntil(order, refundWindowMs),
});

// Whether a coupon is expired or used isn't sent: choosing one gets the
// same answer as typing its code, with the reason it can't be used.
export type CustomerLookupResponseDto = {
  email: string;
  deliveryCountry: Country;
  currency: Currency;
  coupons: {
    code: string;
    discountPercentage: number;
    category: ProductCategory | null;
  }[];
};

export const mapCustomerToDto = ({
  customer,
  coupons,
}: CustomerWithCoupons): CustomerLookupResponseDto => ({
  email: customer.email,
  deliveryCountry: customer.deliveryCountry,
  currency: customer.orderCurrency,
  coupons: coupons.map((coupon) => ({
    code: coupon.code,
    discountPercentage: coupon.discountBasisPoints / 100,
    category: coupon.category,
  })),
});

export type OrderListItemDto = {
  id: string;
  customer: { email: string };
  currency: Currency;
  couponCode: string | null;
  itemCount: number;
  discountMinor: number;
  totalMinor: number;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  expiresAt: string;
  createdAt: string;
};

export type OrdersPageResponseDto = {
  items: OrderListItemDto[];
  pagination: {
    page: number;
    pageSize: number;
    totalItems: number;
    totalPages: number;
  };
};

const mapOrderListItemToDto = (item: OrderListItem): OrderListItemDto => ({
  id: item.id,
  customer: { email: item.customerEmail },
  currency: item.currency,
  couponCode: item.couponCode,
  itemCount: item.itemCount,
  discountMinor: item.discountMinor,
  totalMinor: item.totalMinor,
  status: item.status,
  paymentStatus: item.paymentStatus,
  expiresAt: item.expiresAt.toISOString(),
  createdAt: item.createdAt.toISOString(),
});

export const mapOrdersPageToDto = (
  { items, totalItems }: OrdersPage,
  { page, pageSize }: OrdersListQuery,
): OrdersPageResponseDto => ({
  items: items.map(mapOrderListItemToDto),
  pagination: {
    page,
    pageSize,
    totalItems,
    totalPages: Math.ceil(totalItems / pageSize),
  },
});
