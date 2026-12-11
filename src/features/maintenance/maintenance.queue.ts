import type { JobsOptions } from "bullmq";

import type { Logger } from "../../infrastructure/createLogger.js";
import {
  createJobQueue,
  type JobQueue,
} from "../../infrastructure/queue/jobQueue.js";
import type { MaintenanceJob } from "./maintenance.types.js";

// Maintenance has a queue of its own: its jobs come from schedules, not
// from customers, and a backlog of payments or emails never delays them.
export const MAINTENANCE_QUEUE = "maintenance";

export const MAINTENANCE_JOB_OPTIONS: JobsOptions = {
  // A run that fails isn't retried: the next run comes soon and does the
  // same work.
  attempts: 1,
  removeOnComplete: true,
  // The last failures are kept for people to see why.
  removeOnFail: { count: 100 },
};

type Options = {
  url: string;
  logger: Logger;
};

export const createMaintenanceQueue = ({
  url,
  logger,
}: Options): JobQueue<MaintenanceJob> =>
  createJobQueue<MaintenanceJob>({
    name: MAINTENANCE_QUEUE,
    url,
    logger,
    jobOptions: MAINTENANCE_JOB_OPTIONS,
  });
