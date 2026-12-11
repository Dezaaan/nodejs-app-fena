import { randomUUID } from "node:crypto";

import type { Logger } from "../../infrastructure/createLogger.js";
import type { EmailsProducer } from "../emails/emails.producer.js";
import type { PaymentsProducer } from "../payments/payments.producer.js";
import type { PaymentAttempt } from "../payments/payments.types.js";
import {
  customerNotFound,
  nothingToRefund,
  orderAlreadyPaid,
  orderAlreadyRefunded,
  orderExpired,
  orderNotFound,
  orderNotPaid,
  paymentInProgress,
  refundInProgress,
  refundWindowClosed,
} from "./orders.errors.js";
import { priceOrder } from "./orders.pricing.js";
import type { OrdersRepository, OrdersStore } from "./orders.repository.js";
import type {
  Coupon,
  Customer,
  Order,
  OrderInput,
  OrdersListQuery,
  OrdersPage,
  PricedOrder,
} from "./orders.types.js";

// How much longer an order whose payment is being processed waits after
// its expiresAt: the provider's answer may be on its way. After that it
// expires anyway, and a charge that still goes through is refunded.
export const EXPIRY_GRACE_MS = 2 * 60 * 1000;

// Orders expired per transaction, and the most transactions in one run;
// any left over are expired on the next run.
const EXPIRY_BATCH_SIZE = 100;
const EXPIRY_MAX_BATCHES = 10;

// PostgreSQL's code for a unique constraint violation.
const UNIQUE_VIOLATION = "23505";

const isIdempotencyKeyTaken = (error: unknown) =>
  error instanceof Error &&
  "code" in error &&
  error.code === UNIQUE_VIOLATION &&
  "constraint" in error &&
  error.constraint === "orders_idempotency_key_key";

export type PlaceOrderResult = {
  order: Order;
  // False when the idempotency key belongs to an order placed earlier,
  // which is returned instead of placing another.
  created: boolean;
};

export type CustomerWithCoupons = {
  customer: Customer;
  coupons: Coupon[];
};

export type OrdersService = {
  // The customer placing an order, found by email, with their coupons to
  // choose from. Checks the email before checkout starts.
  findCustomer(email: string): Promise<CustomerWithCoupons>;

  // Prices the order without placing it, so the customer can review it.
  // Fails like placing it would: unknown email, coupon, stock, currency.
  quote(input: OrderInput): Promise<PricedOrder>;

  place(input: OrderInput, idempotencyKey?: string): Promise<PlaceOrderResult>;

  getOrder(orderId: string): Promise<Order>;

  // Asks for another charge of an order whose payment was declined (or
  // never asked for), while it still waits for payment. Answers with the
  // order, its payment processing again.
  retryPayment(orderId: string): Promise<Order>;

  // Asks to give back the whole charge of a paid order, within the refund
  // window after its payment. Answers with the order, its payment
  // refund_pending until the provider has refunded it.
  requestRefund(orderId: string): Promise<Order>;

  // Every customer's orders, newest first, one page at a time.
  listOrders(query: OrdersListQuery): Promise<OrdersPage>;

  // Expires the orders still waiting for payment after their time, giving
  // back their stock and coupons. Run by the maintenance worker; answers
  // with how many expired.
  expireOverdueOrders(): Promise<number>;
};

type Dependencies = {
  ordersRepository: OrdersRepository;
  paymentsProducer: PaymentsProducer;
  emailsProducer: EmailsProducer;
  logger: Logger;
  // How long after paying a customer may ask for a refund.
  refundWindowMs: number;
  // An unpaid order waits this long for payment, then expires.
  paymentWindowMs: number;
  now?: () => Date;
};

// A refund of the whole charge, for the payments worker to carry out.
const newRefund = (
  orderId: string,
  amountMinor: number,
  createdAt: Date,
): PaymentAttempt => ({
  id: randomUUID(),
  orderId,
  kind: "refund",
  status: "requested",
  amountMinor,
  failureReason: null,
  createdAt,
  completedAt: null,
});

// A charge of the order's total, for the payments worker to carry out.
const newCharge = (
  orderId: string,
  amountMinor: number,
  createdAt: Date,
): PaymentAttempt => ({
  id: randomUUID(),
  orderId,
  kind: "charge",
  status: "requested",
  amountMinor,
  failureReason: null,
  createdAt,
  completedAt: null,
});

export const createOrdersService = ({
  ordersRepository,
  paymentsProducer,
  emailsProducer,
  logger,
  refundWindowMs,
  paymentWindowMs,
  now = () => new Date(),
}: Dependencies): OrdersService => {
  // Reads what pricing needs; with `lock`, the products and the coupon stay
  // as read until the transaction ends.
  const price = async (
    store: OrdersStore,
    input: OrderInput,
    lock: boolean,
  ): Promise<{ priced: PricedOrder; couponId: string | null }> => {
    const customer = await store.findCustomerByEmail(input.email);

    if (!customer) {
      throw customerNotFound();
    }

    const products = await store.findProducts(
      input.items.map((item) => item.productId),
      { lock },
    );
    const coupon =
      input.couponCode === undefined
        ? null
        : await store.findCoupon(customer.id, input.couponCode, { lock });

    const priced = priceOrder({
      customer,
      items: input.items,
      products,
      couponCode: input.couponCode,
      coupon,
    });

    return { priced, couponId: priced.coupon ? (coupon?.id ?? null) : null };
  };

  const getOrder = async (orderId: string): Promise<Order> => {
    const order = await ordersRepository.findOrderById(orderId);

    if (!order) {
      throw orderNotFound();
    }

    return order;
  };

  const replay = async (idempotencyKey: string) => {
    const orderId =
      await ordersRepository.findOrderIdByIdempotencyKey(idempotencyKey);

    return orderId ? { order: await getOrder(orderId), created: false } : null;
  };

  const place = async (
    input: OrderInput,
    idempotencyKey?: string,
  ): Promise<PlaceOrderResult> => {
    if (idempotencyKey) {
      const earlier = await replay(idempotencyKey);
      if (earlier) return earlier;
    }

    let order: Order;
    // The confirmation's id, used if the order is paid as soon as placed.
    const confirmationId = randomUUID();

    try {
      // Stock and coupon are checked and taken in one transaction, with
      // their rows locked, so two orders can't both take the last unit or
      // the same coupon. The charge is saved in it too (the outbox), so an
      // order is never placed without its payment being asked for.
      order = await ordersRepository.transaction(async (store) => {
        const { priced, couponId } = await price(store, input, true);
        const createdAt = now();
        const id = randomUUID();
        const expiresAt = new Date(createdAt.getTime() + paymentWindowMs);

        // A coupon may take off the whole price: there is nothing to
        // charge, so the order is paid as soon as it is placed.
        const placed: Order =
          priced.totalMinor === 0
            ? {
                ...priced,
                id,
                status: "completed",
                paymentStatus: "paid",
                createdAt,
                expiresAt,
                payments: [],
                confirmationEmail: { status: "pending", sentAt: null },
                refundEmail: null,
              }
            : {
                ...priced,
                id,
                status: "pending",
                paymentStatus: "processing",
                createdAt,
                expiresAt,
                payments: [newCharge(id, priced.totalMinor, createdAt)],
                confirmationEmail: null,
                refundEmail: null,
              };

        await store.insertOrder(placed, idempotencyKey ?? null);
        await store.reserveStock(placed.lines);

        if (couponId) {
          await store.markCouponUsed(couponId, placed.id);
        }

        // Paid already: counted, and its confirmation saved (the outbox).
        if (placed.status === "completed") {
          await store.countCompletedOrder(placed.id);
          await store.insertConfirmationEmail(confirmationId, placed.id);
        }

        for (const attempt of placed.payments) {
          await store.insertPaymentAttempt(attempt);
        }

        return placed;
      });
    } catch (error) {
      // The same attempt arrived twice at once and the other one won.
      if (idempotencyKey && isIdempotencyKeyTaken(error)) {
        const earlier = await replay(idempotencyKey);
        if (earlier) return earlier;
      }

      throw error;
    }

    logger.info("Order placed", {
      orderId: order.id,
      customerId: order.customerId,
      currency: order.currency,
      totalMinor: order.totalMinor,
    });

    // Only once committed, so a worker never looks for an attempt that
    // isn't saved yet. The customer gets the answer without waiting for
    // the charge, and follows it on the order's page.
    for (const attempt of order.payments) {
      await paymentsProducer.send(attempt.id);
    }

    if (order.status === "completed") {
      await emailsProducer.send(confirmationId);
    }

    return { order, created: true };
  };

  const retryPayment = async (orderId: string): Promise<Order> => {
    // The order is locked, so two retries at once can't both charge it;
    // the second waits, then finds the first one's payment in progress.
    const attempt = await ordersRepository.transaction(async (store) => {
      const order = await store.findOrderPaymentState(orderId, { lock: true });

      if (!order) throw orderNotFound();
      if (order.status === "completed") throw orderAlreadyPaid();
      // Past its time, even if the expiry job hasn't reached it yet.
      if (order.status === "abandoned" || order.expiresAt <= now()) {
        throw orderExpired();
      }
      if (order.paymentStatus === "processing") throw paymentInProgress();

      const charge = newCharge(order.id, order.totalMinor, now());

      await store.insertPaymentAttempt(charge);
      await store.setPaymentStatus(order.id, "processing");

      return charge;
    });

    logger.info("Payment retried", { orderId, attemptId: attempt.id });

    await paymentsProducer.send(attempt.id);

    return getOrder(orderId);
  };

  const requestRefund = async (orderId: string): Promise<Order> => {
    // The order is locked, so two requests at once refund once; the second
    // waits, then finds the first one's refund in progress.
    const attempt = await ordersRepository.transaction(async (store) => {
      const order = await store.findOrderPaymentState(orderId, { lock: true });

      if (!order) throw orderNotFound();
      if (order.paymentStatus === "refund_pending") throw refundInProgress();
      if (order.paymentStatus === "refunded") throw orderAlreadyRefunded();
      if (order.paymentStatus !== "paid") throw orderNotPaid();

      const charge = await store.findSucceededCharge(order.id);

      if (!charge) throw nothingToRefund();

      const refundableUntil = new Date(
        charge.completedAt.getTime() + refundWindowMs,
      );

      if (now() > refundableUntil) throw refundWindowClosed(refundableUntil);

      const refund = newRefund(order.id, charge.amountMinor, now());

      await store.insertPaymentAttempt(refund);
      await store.setPaymentStatus(order.id, "refund_pending");

      return refund;
    });

    logger.info("Refund requested", {
      orderId,
      attemptId: attempt.id,
      amountMinor: attempt.amountMinor,
    });

    // Only once committed; if the queue can't be reached, the outbox relay
    // queues it later.
    await paymentsProducer.send(attempt.id);

    return getOrder(orderId);
  };

  const expireOverdueOrders = async (): Promise<number> => {
    let total = 0;

    for (let batch = 0; batch < EXPIRY_MAX_BATCHES; batch += 1) {
      const expired = await ordersRepository.expireOverdue({
        graceMs: EXPIRY_GRACE_MS,
        limit: EXPIRY_BATCH_SIZE,
      });

      for (const order of expired) {
        logger.info("Order expired", {
          orderId: order.id,
          customerId: order.customerId,
        });
      }

      total += expired.length;

      if (expired.length < EXPIRY_BATCH_SIZE) break;
    }

    return total;
  };

  const findCustomer = async (email: string): Promise<CustomerWithCoupons> => {
    const customer = await ordersRepository.findCustomerByEmail(email);

    if (!customer) {
      throw customerNotFound();
    }

    return {
      customer,
      coupons: await ordersRepository.findCoupons(customer.id),
    };
  };

  return {
    findCustomer,
    quote: async (input) =>
      (await price(ordersRepository, input, false)).priced,
    place,
    getOrder,
    retryPayment,
    requestRefund,
    listOrders: (query) => ordersRepository.listOrders(query),
    expireOverdueOrders,
  };
};
