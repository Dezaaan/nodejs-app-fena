import type { AppConfig } from "../../config/config.js";
import type { Logger } from "../../infrastructure/createLogger.js";
import type { Database } from "../../infrastructure/database/database.types.js";
import type { JobWorker } from "../../infrastructure/queue/jobQueue.js";
import type { EmailsProducer } from "../emails/emails.producer.js";
import { startPaymentsConsumer } from "./payments.consumer.js";
import {
  createPaymentsProducer,
  type PaymentsProducer,
} from "./payments.producer.js";
import {
  createPaymentsDeadLetterQueue,
  createPaymentsQueue,
} from "./payments.queue.js";
import { createPostgresPaymentsRepository } from "./payments.repository.postgres.js";
import { createPaymentsService } from "./payments.service.js";
import { createSimulatedPaymentProvider } from "./simulatedPaymentProvider.js";

export type PaymentsFeature = {
  producer: PaymentsProducer;
  // Started by the payments worker process only (worker.ts payments).
  startConsumer(): JobWorker;
  // Closes the producer's queue connection, if one was opened.
  close(): Promise<void>;
};

type Dependencies = {
  database: Database;
  logger: Logger;
  queueUrl: string;
  config: AppConfig["payments"];
  // Asks for the confirmation email of an order a payment paid.
  emailsProducer: EmailsProducer;
};

export const createPaymentsFeature = ({
  database,
  logger,
  queueUrl,
  config,
  emailsProducer,
}: Dependencies): PaymentsFeature => {
  const queue = createPaymentsQueue({ url: queueUrl, logger });
  const producer = createPaymentsProducer({ queue, logger });

  const startConsumer = (): JobWorker => {
    const deadLetterQueue = createPaymentsDeadLetterQueue({
      url: queueUrl,
      logger,
    });

    const worker = startPaymentsConsumer({
      url: queueUrl,
      concurrency: config.workerConcurrency,
      logger,
      paymentsService: createPaymentsService({
        paymentsRepository: createPostgresPaymentsRepository({ database }),
        paymentProvider: createSimulatedPaymentProvider({
          failureRate: config.failureRate,
          minLatencyMs: config.minLatencyMs,
          maxLatencyMs: config.maxLatencyMs,
        }),
        emailsProducer,
        paymentsProducer: producer,
        logger,
      }),
      deadLetterQueue,
    });

    return {
      close: async () => {
        // Running jobs may still send to the dead-letter queue.
        await worker.close();
        await deadLetterQueue.close();
      },
    };
  };

  return {
    producer,
    startConsumer,
    close: () => queue.close(),
  };
};
