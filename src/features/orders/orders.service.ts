import { randomUUID } from "node:crypto";

import type { Logger } from "../../infrastructure/createLogger.js";
import { customerNotFound, orderNotFound } from "./orders.errors.js";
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

// An unpaid order waits this long for payment, then expires.
export const PAYMENT_WINDOW_MS = 10 * 60 * 1000;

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

  // Every customer's orders, newest first, one page at a time.
  listOrders(query: OrdersListQuery): Promise<OrdersPage>;
};

type Dependencies = {
  ordersRepository: OrdersRepository;
  logger: Logger;
  now?: () => Date;
};

export const createOrdersService = ({
  ordersRepository,
  logger,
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

    try {
      // Stock and coupon are checked and taken in one transaction, with
      // their rows locked, so two orders can't both take the last unit or
      // the same coupon.
      order = await ordersRepository.transaction(async (store) => {
        const { priced, couponId } = await price(store, input, true);
        const createdAt = now();

        const placed: Order = {
          ...priced,
          id: randomUUID(),
          status: "pending",
          paymentStatus: "pending",
          createdAt,
          expiresAt: new Date(createdAt.getTime() + PAYMENT_WINDOW_MS),
        };

        await store.insertOrder(placed, idempotencyKey ?? null);
        await store.reserveStock(placed.lines);

        if (couponId) {
          await store.markCouponUsed(couponId, placed.id);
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

    return { order, created: true };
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
    listOrders: (query) => ordersRepository.listOrders(query),
  };
};
