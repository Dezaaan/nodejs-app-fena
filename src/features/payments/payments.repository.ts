import type { Currency } from "../orders/orders.types.js";
import type { ChargeResult, RefundResult } from "./paymentProvider.js";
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
  // For a refund: the provider's reference of the order's charge, which it
  // gives back. Null for a charge.
  chargeReference: string | null;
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
  // A charge that went through for an order that had expired is given
  // back: `refundId` is the refund attempt saved for it, to queue.
  completeCharge(
    attemptId: string,
    result: ChargeResult,
  ): Promise<{
    answered: boolean;
    orderUpdated: boolean;
    emailId: string | null;
    refundId: string | null;
  }>;

  // Records that the provider refunded, and marks the order's payment
  // refunded (taking a completed order off its customer's completed
  // orders), in one transaction. `answered` is false when the attempt
  // already had its answer (its job ran twice); `orderUpdated` is false
  // when the order wasn't waiting for this refund. `emailId` is the refund
  // confirmation to send, saved in the same transaction.
  completeRefund(
    attemptId: string,
    result: RefundResult,
  ): Promise<{
    answered: boolean;
    orderUpdated: boolean;
    emailId: string | null;
  }>;

  // No try got an answer: the attempt waits for the redrive job.
  markDead(attemptId: string, error: string): Promise<void>;

  // Up to `limit` attempts still waiting for a worker (requested) or
  // being carried out (processing) that haven't changed for `olderThanMs`:
  // their job may have been lost, or never added. Each is marked as
  // changed now, so the next call doesn't take it again straight away, and
  // two calls at once never take the same one.
  takeStale(olderThanMs: number, limit: number): Promise<string[]>;

  // Puts up to `limit` dead attempts sent again fewer than `maxRedrives`
  // times back to requested, oldest first, counting the redrive. Two calls
  // at once never take the same one.
  requeueDead(maxRedrives: number, limit: number): Promise<string[]>;

  // Dead attempts that may still be sent again (`waiting`), and those that
  // were sent again `maxRedrives` times and wait for a person (`givenUp`).
  countDead(maxRedrives: number): Promise<{ waiting: number; givenUp: number }>;
};
