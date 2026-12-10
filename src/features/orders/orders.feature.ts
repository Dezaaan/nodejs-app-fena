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
};

export const createOrdersFeature = ({
  database,
  logger,
  paymentsProducer,
  emailsProducer,
}: Dependencies): OrdersFeature => {
  const service = createOrdersService({
    ordersRepository: createPostgresOrdersRepository({ database }),
    paymentsProducer,
    emailsProducer,
    logger,
  });

  return {
    service,
    controller: createOrdersController({ ordersService: service }),
  };
};
