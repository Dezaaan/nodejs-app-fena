import type { Currency } from "../orders/orders.types.js";
import type { ChargeResult } from "./paymentProvider.js";
import type {
  PaymentAttemptKind,
  PaymentAttemptStatus,
} from "./payments.types.js";

// A claimed attempt, with what the provider needs to know.
export type ClaimedAttempt = {
  id: string;
  orderId: string;
  kind: PaymentAttemptKind;
  amountMinor: number;
  currency: Currency;
};

export type PaymentsRepository = {
  // Takes the attempt for this worker and counts the try. An attempt still
  // processing is taken again: the worker that had it stopped, or a retry
  // of its job runs. Null when there is nothing to do (see findStatus).
  claim(attemptId: string): Promise<ClaimedAttempt | null>;

  // Null when there is no such attempt.
  findStatus(attemptId: string): Promise<PaymentAttemptStatus | null>;

  // Keeps the error of a try that got no answer, for people to see.
  recordError(attemptId: string, error: string): Promise<void>;

  // Records the provider's answer to a charge, and pays the order (counting
  // it among its customer's completed orders, and saving its confirmation
  // email) or marks its payment failed, in one transaction. `answered` is
  // false when the attempt already had its answer (its job ran twice);
  // `orderUpdated` is false when the order no longer waits for this
  // payment. `emailId` is the confirmation to send, when the order was paid.
  completeCharge(
    attemptId: string,
    result: ChargeResult,
  ): Promise<{
    answered: boolean;
    orderUpdated: boolean;
    emailId: string | null;
  }>;

  // No try got an answer: the attempt waits for the redrive job.
  markDead(attemptId: string, error: string): Promise<void>;
};
