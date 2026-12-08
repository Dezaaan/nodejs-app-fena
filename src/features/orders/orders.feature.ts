import type { Logger } from "../../infrastructure/createLogger.js";
import type { Database } from "../../infrastructure/database/database.types.js";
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
};

export const createOrdersFeature = ({
  database,
  logger,
}: Dependencies): OrdersFeature => {
  const service = createOrdersService({
    ordersRepository: createPostgresOrdersRepository({ database }),
    logger,
  });

  return {
    service,
    controller: createOrdersController({ ordersService: service }),
  };
};
