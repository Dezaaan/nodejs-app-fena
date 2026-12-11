import { describe, expect, it } from "vitest";

import { renderOrderConfirmation } from "../../features/emails/orderConfirmationEmail.js";
import { renderRefundConfirmation } from "../../features/emails/refundConfirmationEmail.js";
import type { Order } from "../../features/orders/orders.types.js";

const ORDER: Order = {
  id: "2223fc80-c9b7-4f60-bbf5-536c2c804b87",
  customerId: "cust_001",
  customerEmail: "oliver.bennett@example.com",
  deliveryCountry: "GB",
  currency: "GBP",
  vatBasisPoints: 2000,
  coupon: { code: "WELCOME10", discountBasisPoints: 1000, category: null },
  lines: [
    {
      productId: "prod_001",
      productName: "Oak Dining Table",
      productCategory: "furniture",
      unitPriceMinor: 49900,
      quantity: 1,
      subtotalMinor: 49900,
      discountMinor: 4990,
      vatMinor: 8982,
      totalMinor: 53892,
    },
    {
      productId: "prod_008",
      productName: "Desk Lamp",
      productCategory: null,
      unitPriceMinor: 2999,
      quantity: 2,
      subtotalMinor: 5998,
      discountMinor: 600,
      vatMinor: 1080,
      totalMinor: 6478,
    },
  ],
  subtotalMinor: 55898,
  discountMinor: 5590,
  vatMinor: 10062,
  totalMinor: 60370,
  status: "completed",
  paymentStatus: "paid",
  expiresAt: new Date("2026-12-10T15:40:00Z"),
  createdAt: new Date("2026-12-10T15:30:00Z"),
  payments: [],
  confirmationEmail: { status: "sending", sentAt: null },
  refundEmail: null,
};

describe("order confirmation email", () => {
  it("names the order, its items and how the total was worked out", () => {
    expect(renderOrderConfirmation(ORDER)).toEqual({
      subject: "Order #2C804B87 confirmed",
      text: [
        "Hello,",
        "",
        "Thank you for your order. We have received your payment of £603.70.",
        "",
        "Order #2C804B87",
        "Placed: 10 December 2026 at 15:30 UTC",
        "Delivery country: United Kingdom",
        "",
        "Items (prices exclude VAT)",
        "- Oak Dining Table: 1 × £499.00 = £499.00",
        "- Desk Lamp: 2 × £29.99 = £59.98",
        "",
        "Subtotal: £558.98",
        "Discount (WELCOME10, 10% off): -£55.90",
        "VAT (20%): £100.62",
        "Total paid: £603.70",
        "",
        "Thank you for shopping with us.",
      ].join("\n"),
    });
  });

  it("names a coupon's category, in the order's currency and country", () => {
    const { text } = renderOrderConfirmation({
      ...ORDER,
      deliveryCountry: "IE",
      currency: "EUR",
      vatBasisPoints: 2300,
      coupon: {
        code: "TECH12",
        discountBasisPoints: 1250,
        category: "electronics",
      },
    });

    expect(text).toContain("Delivery country: Ireland");
    expect(text).toContain("Discount (TECH12, 12.5% off electronics): -€55.90");
    expect(text).toContain("VAT (23%): €100.62");
  });

  it("leaves out the discount when there is none", () => {
    const { text } = renderOrderConfirmation({
      ...ORDER,
      coupon: null,
      discountMinor: 0,
    });

    expect(text).not.toContain("Discount");
  });
});

describe("refund confirmation email", () => {
  const REFUNDED: Order = {
    ...ORDER,
    paymentStatus: "refunded",
    payments: [
      {
        id: "8f1d4c1e-0c2a-4c4b-9d1f-3b9a6f0b1a01",
        orderId: ORDER.id,
        kind: "charge",
        status: "succeeded",
        amountMinor: 60370,
        failureReason: null,
        createdAt: new Date("2026-12-10T15:30:00Z"),
        completedAt: new Date("2026-12-10T15:30:03Z"),
      },
      {
        id: "8f1d4c1e-0c2a-4c4b-9d1f-3b9a6f0b1a02",
        orderId: ORDER.id,
        kind: "refund",
        status: "succeeded",
        amountMinor: 60370,
        failureReason: null,
        createdAt: new Date("2026-12-11T09:00:00Z"),
        completedAt: new Date("2026-12-11T09:00:04Z"),
      },
    ],
  };

  it("says how much went back for which order, and when", () => {
    const { subject, text } = renderRefundConfirmation(REFUNDED);

    expect(subject).toBe("Order #2C804B87 refunded");
    expect(text).toBe(
      [
        "Hello,",
        "",
        "We have refunded £603.70 for your order #2C804B87. Depending on your bank, it may take 5 to 10 working days to reach your account.",
        "",
        "Order #2C804B87",
        "Placed: 10 December 2026 at 15:30 UTC",
        "Refunded: 11 December 2026 at 09:00 UTC",
        "Amount refunded: £603.70",
        "",
        "Thank you for shopping with us.",
      ].join("\n"),
    );
  });
});
