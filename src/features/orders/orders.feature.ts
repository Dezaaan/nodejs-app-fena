import type { AppConfig } from "../../config/config.js";
import type { Logger } from "../../infrastructure/createLogger.js";
import type { Database } from "../../infrastructure/database/database.types.js";
import type { EmailsProducer } from "../emails/emails.producer.js";
import type { PaymentsProducer } from "../payments/payments.producer.js";
import {
  createOrdersController,
  type OrdersController,
} from "./orders.controller.js";
import { createPostgresOrdersRepository } from "./orders.repository.postgres.js";
import { createOrdersService, type OrdersService } from "./orders.service.js";

export type OrdersFeature = {
  service: OrdersService;
  controller: OrdersController;
};

type Dependencies = {
  database: Database;
  logger: Logger;
  paymentsProducer: PaymentsProducer;
  emailsProducer: EmailsProducer;
  config: AppConfig["orders"];
};

export const createOrdersFeature = ({
  database,
  logger,
  paymentsProducer,
  emailsProducer,
  config,
}: Dependencies): OrdersFeature => {
  const service = createOrdersService({
    ordersRepository: createPostgresOrdersRepository({ database }),
    paymentsProducer,
    emailsProducer,
    logger,
    refundWindowMs: config.refundWindowMs,
    paymentWindowMs: config.paymentWindowMs,
  });

  return {
    service,
    controller: createOrdersController({
      ordersService: service,
      refundWindowMs: config.refundWindowMs,
    }),
  };
};
