import type { Logger } from "../../infrastructure/createLogger.js";
import {
  createPaymentsProducer,
  type PaymentsProducer,
} from "./payments.producer.js";
import { createPaymentsQueue } from "./payments.queue.js";

export type PaymentsFeature = {
  producer: PaymentsProducer;
  // Closes the queue connection, if one was opened.
  close(): Promise<void>;
};

type Dependencies = {
  logger: Logger;
  queueUrl: string;
};

export const createPaymentsFeature = ({
  logger,
  queueUrl,
}: Dependencies): PaymentsFeature => {
  const queue = createPaymentsQueue({ url: queueUrl, logger });

  return {
    producer: createPaymentsProducer({ queue, logger }),
    close: () => queue.close(),
  };
};
