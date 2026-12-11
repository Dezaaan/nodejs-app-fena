import type { Logger } from "../../infrastructure/createLogger.js";
import type { JobWorker } from "../../infrastructure/queue/jobQueue.js";
import type { EmailsRedrive } from "../emails/emails.redrive.js";
import type { EmailsRelay } from "../emails/emails.relay.js";
import type { OrdersService } from "../orders/orders.service.js";
import type { PaymentsRedrive } from "../payments/payments.redrive.js";
import type { PaymentsRelay } from "../payments/payments.relay.js";
import { startMaintenanceConsumer } from "./maintenance.consumer.js";
import { createMaintenanceQueue } from "./maintenance.queue.js";
import type { MaintenanceTask } from "./maintenance.types.js";

// How often each task runs. An unpaid order is expired at most this long
// after its expiresAt.
export const EXPIRE_ORDERS_EVERY_MS = 30_000;
export const OUTBOX_RELAY_EVERY_MS = 30_000;
export const REDRIVE_EVERY_MS = 60_000;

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
  paymentsRelay: PaymentsRelay;
  emailsRelay: EmailsRelay;
  paymentsRedrive: PaymentsRedrive;
  emailsRedrive: EmailsRedrive;
};

export const createMaintenanceFeature = ({
  logger,
  queueUrl,
  ordersService,
  paymentsRelay,
  emailsRelay,
  paymentsRedrive,
  emailsRedrive,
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
    {
      name: "outbox-relay",
      everyMs: OUTBOX_RELAY_EVERY_MS,
      run: async () => {
        // Both run even if one fails; the run fails if either did.
        const results = await Promise.allSettled([
          paymentsRelay.relay(),
          emailsRelay.relay(),
        ]);
        const failed = results.find((result) => result.status === "rejected");

        if (failed) throw failed.reason;
      },
    },
    {
      name: "redrive-payments",
      everyMs: REDRIVE_EVERY_MS,
      run: async () => {
        await paymentsRedrive.redrive();
      },
    },
    {
      name: "redrive-emails",
      everyMs: REDRIVE_EVERY_MS,
      run: async () => {
        await emailsRedrive.redrive();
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
