import type { PaymentAttempt } from "../payments/payments.types.js";
import type {
  Coupon,
  Customer,
  Order,
  OrderableProduct,
  OrderLine,
  OrderPaymentState,
  OrdersListQuery,
  OrdersPage,
  PaymentStatus,
} from "./orders.types.js";

// `lock`: inside a transaction, keep other transactions from changing the
// rows until this one ends (SELECT ... FOR UPDATE).
type ReadOptions = { lock?: boolean };

export type OrdersStore = {
  findCustomerByEmail(email: string): Promise<Customer | null>;

  findProducts(
    productIds: string[],
    options?: ReadOptions,
  ): Promise<OrderableProduct[]>;

  // Codes are matched case-insensitively, among this customer's coupons only.
  findCoupon(
    customerId: string,
    code: string,
    options?: ReadOptions,
  ): Promise<Coupon | null>;

  // All of the customer's coupons, expired and used ones included, by code.
  findCoupons(customerId: string): Promise<Coupon[]>;

  insertOrder(order: Order, idempotencyKey: string | null): Promise<void>;

  // Takes the ordered units out of stock.
  reserveStock(lines: OrderLine[]): Promise<void>;

  markCouponUsed(couponId: string, orderId: string): Promise<void>;

  // The order was paid: its customer has one more completed order.
  countCompletedOrder(orderId: string): Promise<void>;

  // Saves the order's confirmation for the emails worker to send (the
  // outbox).
  insertConfirmationEmail(emailId: string, orderId: string): Promise<void>;

  // Saves an attempt for the payments worker to carry out (the outbox).
  insertPaymentAttempt(attempt: PaymentAttempt): Promise<void>;

  // With `lock`, nothing else changes the order until the transaction ends.
  findOrderPaymentState(
    orderId: string,
    options?: ReadOptions,
  ): Promise<OrderPaymentState | null>;

  // The charge that paid the order, if it was charged: what a refund gives
  // back.
  findSucceededCharge(
    orderId: string,
  ): Promise<{ amountMinor: number; completedAt: Date } | null>;

  setPaymentStatus(
    orderId: string,
    paymentStatus: PaymentStatus,
  ): Promise<void>;

  findOrderById(orderId: string): Promise<Order | null>;

  findOrderIdByIdempotencyKey(key: string): Promise<string | null>;

  // Newest first.
  listOrders(query: OrdersListQuery): Promise<OrdersPage>;
};

export type ExpiredOrder = {
  id: string;
  customerId: string;
};

export type OrdersRepository = OrdersStore & {
  // Runs `work` in one transaction; the store it gets queries inside it.
  transaction<T>(work: (store: OrdersStore) => Promise<T>): Promise<T>;

  // Expires up to `limit` orders still waiting for payment after their
  // expiresAt, oldest first, in one transaction: each is abandoned, its
  // payment expired, its stock and coupon given back, and its customer's
  // abandoned orders counted. An order whose payment is being processed
  // gets `graceMs` more, as its answer may be on its way. Orders another transaction holds are skipped, so several
  // workers can run this at once; they are expired next time.
  expireOverdue(options: {
    graceMs: number;
    limit: number;
  }): Promise<ExpiredOrder[]>;
};
