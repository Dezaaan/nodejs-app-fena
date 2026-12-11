import type { Order } from "../orders/orders.types.js";
import { dateTime, money, orderNumber } from "./orderConfirmationEmail.js";

// The email a customer gets once their order is refunded: how much went
// back, and when.

export const renderRefundConfirmation = (
  order: Order,
): { subject: string; text: string } => {
  const number = orderNumber(order.id);
  const refund = order.payments
    .filter(
      (attempt) => attempt.kind === "refund" && attempt.status === "succeeded",
    )
    .at(-1);
  const amount = money(refund?.amountMinor ?? order.totalMinor, order.currency);

  const lines = [
    "Hello,",
    "",
    `We have refunded ${amount} for your order ${number}. Depending on your bank, it may take 5 to 10 working days to reach your account.`,
    "",
    `Order ${number}`,
    `Placed: ${dateTime(order.createdAt)}`,
    ...(refund?.completedAt
      ? [`Refunded: ${dateTime(refund.completedAt)}`]
      : []),
    `Amount refunded: ${amount}`,
    "",
    "Thank you for shopping with us.",
  ];

  return { subject: `Order ${number} refunded`, text: lines.join("\n") };
};
