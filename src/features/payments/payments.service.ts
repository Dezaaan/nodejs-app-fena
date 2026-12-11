import type { Logger } from "../../infrastructure/createLogger.js";
import { PermanentJobError } from "../../infrastructure/queue/jobQueue.js";
import type { EmailsProducer } from "../emails/emails.producer.js";
import type { PaymentProvider } from "./paymentProvider.js";
import type { PaymentsRepository } from "./payments.repository.js";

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
  logger: Logger;
};

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export const createPaymentsService = ({
  paymentsRepository,
  paymentProvider,
  emailsProducer,
  logger,
}: Dependencies): PaymentsService => {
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

    if (attempt.kind !== "charge") {
      throw new PermanentJobError(`Refunds aren't supported yet`);
    }

    let result;

    try {
      result = await paymentProvider.charge({
        idempotencyKey: attempt.id,
        orderId: attempt.orderId,
        amountMinor: attempt.amountMinor,
        currency: attempt.currency,
      });
    } catch (error) {
      // Kept so people can see why the payment is late. The job's own
      // error is the one that matters, so a failure here is only logged.
      await paymentsRepository
        .recordError(attempt.id, messageOf(error))
        .catch((recordError: unknown) => {
          logger.error("Failed to record a payment error", {
            attemptId,
            error: recordError,
          });
        });

      throw error;
    }

    const { answered, orderUpdated, emailId } =
      await paymentsRepository.completeCharge(attempt.id, result);

    if (!answered) {
      logger.info("Payment attempt already answered", { attemptId });

      return;
    }

    if (!orderUpdated) {
      // The order expired while the charge was on its way. A charge that
      // went through is refunded (refunds come with a later change).
      logger.warn("Payment answered after the order stopped waiting", {
        attemptId,
        orderId: attempt.orderId,
        outcome: result.outcome,
      });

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
