import type { Currency } from "../orders/orders.types.js";

// The company that takes the money (a card processor). The payments worker
// is its only caller, so a slow or unreachable provider never holds up a
// request.

export type ChargeRequest = {
  // Charging twice with the same key charges once and answers the same
  // again. The payment attempt's id, so a job run twice, or sent again from
  // the dead-letter queue, can't charge the customer twice.
  idempotencyKey: string;
  orderId: string;
  amountMinor: number;
  currency: Currency;
};

// A decline is an answer, not an error: asking again won't change it.
export type ChargeResult =
  | { outcome: "succeeded"; reference: string }
  | { outcome: "declined"; reason: string };

export type RefundRequest = {
  // As for a charge: refunding twice with the same key refunds once. The
  // refund attempt's id.
  idempotencyKey: string;
  // The provider's reference of the charge to give back.
  chargeReference: string;
  amountMinor: number;
  currency: Currency;
};

// A refund of a charge the provider took is always accepted.
export type RefundResult = { reference: string };

export type PaymentProvider = {
  // Throws when there is no answer (the provider is down, or timed out):
  // the charge may or may not have happened, so the job asks again with
  // the same key.
  charge(request: ChargeRequest): Promise<ChargeResult>;

  // Gives back the whole of a charge. Throws when there is no answer, like
  // charge: the job asks again with the same key.
  refund(request: RefundRequest): Promise<RefundResult>;

  // Whether the provider answers now (its health check), so dead payments
  // are sent again only once it is back.
  isAvailable(): Promise<boolean>;
};
