import type { Country, Currency, Order } from "../orders/orders.types.js";

// The email a customer gets once their order is paid: what they bought,
// what they paid and how the total was worked out, as the order's page
// shows it.

const COUNTRY_NAMES: Record<Country, string> = {
  GB: "United Kingdom",
  IE: "Ireland",
};

// The number the order's page shows.
export const orderNumber = (orderId: string) =>
  `#${orderId.slice(-8).toUpperCase()}`;

export const money = (amountMinor: number, currency: Currency) =>
  new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(
    amountMinor / 100,
  );

// Basis points as a percentage: 2000 is "20%", 1250 is "12.5%".
const percentage = (basisPoints: number) => `${basisPoints / 100}%`;

// Times are given in UTC: the email doesn't know the customer's time zone.
export const dateTime = (date: Date) =>
  `${new Intl.DateTimeFormat("en-GB", {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(date)} UTC`;

export const renderOrderConfirmation = (
  order: Order,
): { subject: string; text: string } => {
  const number = orderNumber(order.id);
  const format = (amountMinor: number) => money(amountMinor, order.currency);
  const { coupon } = order;

  const lines = [
    "Hello,",
    "",
    `Thank you for your order. We have received your payment of ${format(order.totalMinor)}.`,
    "",
    `Order ${number}`,
    `Placed: ${dateTime(order.createdAt)}`,
    `Delivery country: ${COUNTRY_NAMES[order.deliveryCountry]}`,
    "",
    "Items (prices exclude VAT)",
    ...order.lines.map(
      (line) =>
        `- ${line.productName}: ${line.quantity} × ${format(line.unitPriceMinor)} = ${format(line.subtotalMinor)}`,
    ),
    "",
    `Subtotal: ${format(order.subtotalMinor)}`,
    ...(coupon && order.discountMinor > 0
      ? [
          `Discount (${coupon.code}, ${percentage(coupon.discountBasisPoints)} off${
            coupon.category ? ` ${coupon.category}` : ""
          }): -${format(order.discountMinor)}`,
        ]
      : []),
    `VAT (${percentage(order.vatBasisPoints)}): ${format(order.vatMinor)}`,
    `Total paid: ${format(order.totalMinor)}`,
    "",
    "Thank you for shopping with us.",
  ];

  return { subject: `Order ${number} confirmed`, text: lines.join("\n") };
};
