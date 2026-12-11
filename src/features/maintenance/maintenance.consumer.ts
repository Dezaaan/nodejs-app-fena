import type { Logger } from "../../infrastructure/createLogger.js";
import {
  PermanentJobError,
  startJobWorker,
  type JobQueue,
  type JobWorker,
} from "../../infrastructure/queue/jobQueue.js";
import { MAINTENANCE_QUEUE } from "./maintenance.queue.js";
import type { MaintenanceJob, MaintenanceTask } from "./maintenance.types.js";

// Sets up each task's schedule, then takes the jobs the schedules add off
// the maintenance queue and runs their task. Runs in a worker process
// started for this queue (worker.ts maintenance). Every copy sets up the
// same schedules, which replaces them rather than adding more, and each
// run goes to one copy.

type Options = {
  url: string;
  logger: Logger;
  queue: JobQueue<MaintenanceJob>;
  tasks: MaintenanceTask[];
};

export const startMaintenanceConsumer = async ({
  url,
  logger,
  queue,
  tasks,
}: Options): Promise<JobWorker> => {
  const byName = new Map(tasks.map((task) => [task.name, task]));

  for (const task of tasks) {
    await queue.schedule(task.name, task.everyMs, { task: task.name });
  }

  return startJobWorker<MaintenanceJob>({
    name: MAINTENANCE_QUEUE,
    url,
    // One run at a time per worker; runs are short.
    concurrency: 1,
    logger,
    process: async ({ task: name }) => {
      const task = byName.get(name);

      // A schedule left by a version that had this task.
      if (!task)
        throw new PermanentJobError(`Unknown maintenance task ${name}`);

      await task.run();
    },
  });
};
