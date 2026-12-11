import type { AppConfig } from "../../config/config.js";
import type { Logger } from "../../infrastructure/createLogger.js";
import type { Database } from "../../infrastructure/database/database.types.js";
import type { JobWorker } from "../../infrastructure/queue/jobQueue.js";
import type { FileStorage } from "../../infrastructure/storage/fileStorage.js";
import type { SimulatedOutages } from "../../shared/simulation/simulatedOutages.js";
import { createPostgresOrdersRepository } from "../orders/orders.repository.postgres.js";
import { startEmailsConsumer } from "./emails.consumer.js";
import {
  createEmailsController,
  type EmailsController,
} from "./emails.controller.js";
import {
  createEmailsProducer,
  type EmailsProducer,
} from "./emails.producer.js";
import {
  createEmailsDeadLetterQueue,
  createEmailsQueue,
} from "./emails.queue.js";
import { createEmailsRedrive, type EmailsRedrive } from "./emails.redrive.js";
import { createEmailsRelay, type EmailsRelay } from "./emails.relay.js";
import { createPostgresEmailsRepository } from "./emails.repository.postgres.js";
import { createEmailsService } from "./emails.service.js";
import { createSimulatedEmailSender } from "./simulatedEmailSender.js";
import { createSimulatedMailbox } from "./simulatedMailbox.js";
import { createSentEmailsService } from "./sentEmails.service.js";

export type EmailsFeature = {
  producer: EmailsProducer;
  // Queues again the emails whose job was lost; the maintenance worker
  // runs it.
  relay: EmailsRelay;
  // Sends dead emails again once the email server is back; the
  // maintenance worker runs it.
  redrive: EmailsRedrive;
  // Shows the emails customers were sent, from the simulated server.
  controller: EmailsController;
  // Started by the emails worker process only (worker.ts emails).
  startConsumer(): JobWorker;
  // Closes the producer's and the redrive's queue connections, if opened.
  close(): Promise<void>;
};

type Dependencies = {
  database: Database;
  logger: Logger;
  storage: FileStorage;
  queueUrl: string;
  config: AppConfig["emails"];
  // The simulated email server's outage switch.
  outages: SimulatedOutages;
};

export const createEmailsFeature = ({
  database,
  logger,
  storage,
  queueUrl,
  config,
  outages,
}: Dependencies): EmailsFeature => {
  const queue = createEmailsQueue({ url: queueUrl, logger });
  const producer = createEmailsProducer({ queue, logger });
  const emailsRepository = createPostgresEmailsRepository({ database });
  const emailSender = createSimulatedEmailSender({
    storage,
    from: config.from,
    failureRate: config.failureRate,
    minLatencyMs: config.minLatencyMs,
    maxLatencyMs: config.maxLatencyMs,
    isDown: () => outages.isDown("emails"),
  });
  // The redrive's own, to remove the dead letters it sends again.
  const deadLetters = createEmailsDeadLetterQueue({ url: queueUrl, logger });

  const startConsumer = (): JobWorker => {
    const deadLetterQueue = createEmailsDeadLetterQueue({
      url: queueUrl,
      logger,
    });
    const ordersRepository = createPostgresOrdersRepository({ database });

    const worker = startEmailsConsumer({
      url: queueUrl,
      concurrency: config.workerConcurrency,
      logger,
      emailsService: createEmailsService({
        emailsRepository,
        emailSender,
        findOrder: (orderId) => ordersRepository.findOrderById(orderId),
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
    relay: createEmailsRelay({ emailsRepository, producer, logger }),
    redrive: createEmailsRedrive({
      emailsRepository,
      emailSender,
      producer,
      deadLetterQueue: deadLetters,
      logger,
    }),
    controller: createEmailsController({
      sentEmailsService: createSentEmailsService({
        emailsRepository,
        mailbox: createSimulatedMailbox({ storage }),
      }),
    }),
    startConsumer,
    close: async () => {
      await Promise.all([queue.close(), deadLetters.close()]);
    },
  };
};
