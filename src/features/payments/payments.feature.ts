import type { AppConfig } from "../../config/config.js";
import type { Logger } from "../../infrastructure/createLogger.js";
import type { Database } from "../../infrastructure/database/database.types.js";
import type { JobWorker } from "../../infrastructure/queue/jobQueue.js";
import type { SimulatedOutages } from "../../shared/simulation/simulatedOutages.js";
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
import {
  createPaymentsRedrive,
  type PaymentsRedrive,
} from "./payments.redrive.js";
import { createPaymentsRelay, type PaymentsRelay } from "./payments.relay.js";
import { createPostgresPaymentsRepository } from "./payments.repository.postgres.js";
import { createPaymentsService } from "./payments.service.js";
import { createSimulatedPaymentProvider } from "./simulatedPaymentProvider.js";

export type PaymentsFeature = {
  producer: PaymentsProducer;
  // Queues again the attempts whose job was lost; the maintenance worker
  // runs it.
  relay: PaymentsRelay;
  // Sends dead payments again once the provider is back; the maintenance
  // worker runs it.
  redrive: PaymentsRedrive;
  // Started by the payments worker process only (worker.ts payments).
  startConsumer(): JobWorker;
  // Closes the producer's and the redrive's queue connections, if opened.
  close(): Promise<void>;
};

type Dependencies = {
  database: Database;
  logger: Logger;
  queueUrl: string;
  config: AppConfig["payments"];
  // Asks for the confirmation email of an order a payment paid.
  emailsProducer: EmailsProducer;
  // The simulated provider's outage switch.
  outages: SimulatedOutages;
};

export const createPaymentsFeature = ({
  database,
  logger,
  queueUrl,
  config,
  emailsProducer,
  outages,
}: Dependencies): PaymentsFeature => {
  const queue = createPaymentsQueue({ url: queueUrl, logger });
  const producer = createPaymentsProducer({ queue, logger });
  const paymentsRepository = createPostgresPaymentsRepository({ database });
  const paymentProvider = createSimulatedPaymentProvider({
    failureRate: config.failureRate,
    minLatencyMs: config.minLatencyMs,
    maxLatencyMs: config.maxLatencyMs,
    isDown: () => outages.isDown("payments"),
  });
  // The redrive's own, to remove the dead letters it sends again.
  const deadLetters = createPaymentsDeadLetterQueue({ url: queueUrl, logger });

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
        paymentsRepository,
        paymentProvider,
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
    relay: createPaymentsRelay({ paymentsRepository, producer, logger }),
    redrive: createPaymentsRedrive({
      paymentsRepository,
      paymentProvider,
      producer,
      deadLetterQueue: deadLetters,
      logger,
    }),
    startConsumer,
    close: async () => {
      await Promise.all([queue.close(), deadLetters.close()]);
    },
  };
};
