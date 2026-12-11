import { AppError } from "../../shared/errors/AppError.js";
import type { ProductCategory } from "../products/products.types.js";
import type { Currency } from "./orders.types.js";

// Why an order can't be placed. Each has its own code, so the client can
// show the message next to the field it is about (email, coupon) or mark
// the products in `details`.

export const customerNotFound = () =>
  new AppError({
    statusCode: 404,
    code: "CUSTOMER_NOT_FOUND",
    message: "No customer has this email address",
  });

export const productsNotFound = (productIds: string[]) =>
  new AppError({
    statusCode: 422,
    code: "PRODUCT_NOT_FOUND",
    message: "Some products no longer exist",
    details: { productIds },
  });

export const productsNotSoldInCurrency = (
  productIds: string[],
  currency: Currency,
) =>
  new AppError({
    statusCode: 422,
    code: "PRODUCT_NOT_SOLD_IN_CURRENCY",
    message: `Some products aren't sold in ${currency}, the customer's currency`,
    details: { productIds, currency },
  });

export const insufficientStock = (
  products: { productId: string; available: number }[],
) =>
  new AppError({
    statusCode: 409,
    code: "INSUFFICIENT_STOCK",
    message: "Some products don't have enough stock",
    details: { products },
  });

// Also for a code that only another customer holds: saying so would tell
// anyone which codes exist.
export const couponNotFound = () =>
  new AppError({
    statusCode: 422,
    code: "COUPON_NOT_FOUND",
    message: "This customer has no coupon with this code",
  });

export const couponExpired = () =>
  new AppError({
    statusCode: 422,
    code: "COUPON_EXPIRED",
    message: "This coupon has expired",
  });

export const couponAlreadyUsed = () =>
  new AppError({
    statusCode: 409,
    code: "COUPON_ALREADY_USED",
    message: "This coupon has already been used",
  });

export const couponNotApplicable = (category: ProductCategory) =>
  new AppError({
    statusCode: 422,
    code: "COUPON_NOT_APPLICABLE",
    message: `This coupon is for ${category} only, and the order has no ${category}`,
    details: { category },
  });

export const orderNotFound = () =>
  new AppError({
    statusCode: 404,
    code: "ORDER_NOT_FOUND",
    message: "Order not found",
  });

// Why an order can't be paid for again.

export const orderAlreadyPaid = () =>
  new AppError({
    statusCode: 409,
    code: "ORDER_ALREADY_PAID",
    message: "This order has already been paid",
  });

export const orderExpired = () =>
  new AppError({
    statusCode: 409,
    code: "ORDER_EXPIRED",
    message: "This order has expired; place it again",
  });

export const paymentInProgress = () =>
  new AppError({
    statusCode: 409,
    code: "PAYMENT_IN_PROGRESS",
    message: "A payment for this order is already in progress",
  });

// Why an order can't be refunded.

export const orderNotPaid = () =>
  new AppError({
    statusCode: 409,
    code: "ORDER_NOT_PAID",
    message: "This order hasn't been paid, so there is nothing to refund",
  });

// Paid without a charge: a coupon took off the whole price.
export const nothingToRefund = () =>
  new AppError({
    statusCode: 409,
    code: "NOTHING_TO_REFUND",
    message: "Nothing was charged for this order",
  });

export const refundInProgress = () =>
  new AppError({
    statusCode: 409,
    code: "REFUND_IN_PROGRESS",
    message: "A refund for this order is already in progress",
  });

export const orderAlreadyRefunded = () =>
  new AppError({
    statusCode: 409,
    code: "ORDER_ALREADY_REFUNDED",
    message: "This order has already been refunded",
  });

export const refundWindowClosed = (refundableUntil: Date) =>
  new AppError({
    statusCode: 409,
    code: "REFUND_WINDOW_CLOSED",
    message: "The time to ask for a refund of this order is over",
    details: { refundableUntil: refundableUntil.toISOString() },
  });
