import type { Logger } from "../../infrastructure/createLogger.js";
import { PermanentJobError } from "../../infrastructure/queue/jobQueue.js";
import type { EmailsProducer } from "../emails/emails.producer.js";
import type { PaymentProvider } from "./paymentProvider.js";
import type { PaymentsProducer } from "./payments.producer.js";
import type {
  ClaimedAttempt,
  PaymentsRepository,
} from "./payments.repository.js";

// Carries out payment attempts: what the payments worker runs for each job.
export type PaymentsService = {
  // Throws when the provider gives no answer, so the job is retried; the
  // attempt's id is the idempotency key, so a retry never charges twice.
  process(attemptId: string): Promise<void>;

  // The job failed for good: the attempt waits for the redrive job.
  markDead(attemptId: string, error: Error): Promise<void>;
};

type Dependencies = {
  paymentsRepository: PaymentsRepository;
  paymentProvider: PaymentProvider;
  emailsProducer: EmailsProducer;
  // Sends the refund of a charge that came after its order expired.
  paymentsProducer: PaymentsProducer;
  logger: Logger;
};

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export const createPaymentsService = ({
  paymentsRepository,
  paymentProvider,
  emailsProducer,
  paymentsProducer,
  logger,
}: Dependencies): PaymentsService => {
  // Asks the provider, keeping the error of a try that got no answer, for
  // people to see why the payment is late. The
  // job's own error is the one that matters, so a failure to keep it is
  // only logged.
  const ask = async <T>(attemptId: string, call: () => Promise<T>) => {
    try {
      return await call();
    } catch (error) {
      await paymentsRepository
        .recordError(attemptId, messageOf(error))
        .catch((recordError: unknown) => {
          logger.error("Failed to record a payment error", {
            attemptId,
            error: recordError,
          });
        });

      throw error;
    }
  };

  const refund = async (attempt: ClaimedAttempt): Promise<void> => {
    // A refund is only asked for an order that was charged.
    if (!attempt.chargeReference) {
      throw new PermanentJobError(
        `Refund ${attempt.id} has no charge to give back`,
      );
    }

    const { chargeReference } = attempt;
    const result = await ask(attempt.id, () =>
      paymentProvider.refund({
        idempotencyKey: attempt.id,
        chargeReference,
        amountMinor: attempt.amountMinor,
        currency: attempt.currency,
      }),
    );

    const { answered, orderUpdated, emailId } =
      await paymentsRepository.completeRefund(attempt.id, result);

    if (!answered) {
      logger.info("Payment attempt already answered", {
        attemptId: attempt.id,
      });

      return;
    }

    if (!orderUpdated) {
      logger.warn("Refund answered for an order not waiting for it", {
        attemptId: attempt.id,
        orderId: attempt.orderId,
      });

      return;
    }

    logger.info("Order refunded", {
      attemptId: attempt.id,
      orderId: attempt.orderId,
      amountMinor: attempt.amountMinor,
      currency: attempt.currency,
    });

    // As for the confirmation: only once committed, and if it can't be
    // queued, the outbox relay queues it later.
    if (emailId) {
      await emailsProducer.send(emailId);
    }
  };

  const process = async (attemptId: string): Promise<void> => {
    const attempt = await paymentsRepository.claim(attemptId);

    if (!attempt) {
      const status = await paymentsRepository.findStatus(attemptId);

      if (status === null) {
        throw new PermanentJobError(`Payment attempt ${attemptId} not found`);
      }

      // Already answered (the job ran twice), or dead and waiting for the
      // redrive job, which queues it again once it is requested.
      logger.info("Payment attempt skipped", { attemptId, status });

      return;
    }

    if (attempt.kind === "refund") {
      await refund(attempt);

      return;
    }

    const result = await ask(attempt.id, () =>
      paymentProvider.charge({
        idempotencyKey: attempt.id,
        orderId: attempt.orderId,
        amountMinor: attempt.amountMinor,
        currency: attempt.currency,
      }),
    );

    const { answered, orderUpdated, emailId, refundId } =
      await paymentsRepository.completeCharge(attempt.id, result);

    if (!answered) {
      logger.info("Payment attempt already answered", { attemptId });

      return;
    }

    if (!orderUpdated) {
      // The order expired while the charge was on its way. A charge that
      // went through is given back.
      logger.warn("Payment answered after the order stopped waiting", {
        attemptId,
        orderId: attempt.orderId,
        outcome: result.outcome,
        ...(refundId && { refundId }),
      });

      // Like the email below: if it can't be queued, the outbox relay
      // queues it later.
      if (refundId) {
        await paymentsProducer.send(refundId);
      }

      return;
    }

    logger.info(
      result.outcome === "succeeded" ? "Order paid" : "Payment declined",
      {
        attemptId,
        orderId: attempt.orderId,
        amountMinor: attempt.amountMinor,
        currency: attempt.currency,
        ...(result.outcome === "declined" && { reason: result.reason }),
      },
    );

    // Only once the payment is committed, and never holding it up: if the
    // email can't be queued, the payment stands and the outbox relay
    // queues the email later.
    if (emailId) {
      await emailsProducer.send(emailId);
    }
  };

  return {
    process,
    markDead: (attemptId, error) =>
      paymentsRepository.markDead(attemptId, error.message),
  };
};
