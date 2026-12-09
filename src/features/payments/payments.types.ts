// How they change: see the create-payment-attempts migration.
export const PAYMENT_ATTEMPT_KINDS = ["charge", "refund"] as const;

export type PaymentAttemptKind = (typeof PAYMENT_ATTEMPT_KINDS)[number];

export const PAYMENT_ATTEMPT_STATUSES = [
  "requested",
  "processing",
  "succeeded",
  "failed",
  "dead",
] as const;

export type PaymentAttemptStatus = (typeof PAYMENT_ATTEMPT_STATUSES)[number];

// One try to charge an order or refund it.
export type PaymentAttempt = {
  id: string;
  orderId: string;
  kind: PaymentAttemptKind;
  status: PaymentAttemptStatus;
  // Minor units of the order's currency.
  amountMinor: number;
  // Why the provider declined; null unless failed.
  failureReason: string | null;
  createdAt: Date;
  // When the provider answered.
  completedAt: Date | null;
};

// A job of the payments queue. Everything else is read from the attempt's
// row, which may have changed since the job was added.
export type PaymentJob = {
  attemptId: string;
};
