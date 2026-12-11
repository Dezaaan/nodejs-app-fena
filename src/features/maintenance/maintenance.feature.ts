import type { Logger } from "../../infrastructure/createLogger.js";
import type { JobWorker } from "../../infrastructure/queue/jobQueue.js";
import type { OrdersService } from "../orders/orders.service.js";
import { startMaintenanceConsumer } from "./maintenance.consumer.js";
import { createMaintenanceQueue } from "./maintenance.queue.js";
import type { MaintenanceTask } from "./maintenance.types.js";

// How often each task runs. An unpaid order is expired at most this long
// after its expiresAt.
export const EXPIRE_ORDERS_EVERY_MS = 30_000;

export type MaintenanceFeature = {
  tasks: MaintenanceTask[];
  // Started by the maintenance worker process only (worker.ts
  // maintenance). Fails if the schedules can't be set up.
  startConsumer(): Promise<JobWorker>;
  // Closes the queue connection, if one was opened.
  close(): Promise<void>;
};

type Dependencies = {
  logger: Logger;
  queueUrl: string;
  ordersService: OrdersService;
};

export const createMaintenanceFeature = ({
  logger,
  queueUrl,
  ordersService,
}: Dependencies): MaintenanceFeature => {
  const queue = createMaintenanceQueue({ url: queueUrl, logger });

  const tasks: MaintenanceTask[] = [
    {
      name: "expire-orders",
      everyMs: EXPIRE_ORDERS_EVERY_MS,
      run: async () => {
        await ordersService.expireOverdueOrders();
      },
    },
  ];

  return {
    tasks,
    startConsumer: () =>
      startMaintenanceConsumer({ url: queueUrl, logger, queue, tasks }),
    close: () => queue.close(),
  };
};
