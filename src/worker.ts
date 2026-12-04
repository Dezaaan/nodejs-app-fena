// Runs background jobs, started apart from the API (npm run dev:worker,
// node dist/worker.js), so a heavy job never slows down requests, and
// workers scale on their own.
//
// No feature has background jobs yet. To add one, the feature creates its
// queue with createJobQueue() (the API adds jobs to it), and a worker for it
// is started below:
//   workers.push(
//     startJobWorker({
//       name: REPORTS_QUEUE,
//       url: config.queue.url,
//       concurrency: config.worker.concurrency,
//       logger,
//       process: reports.processReport,
//     }),
//   );
import { createContainer } from "./app/container.js";
import { createConfig } from "./config/config.js";
import { createEnv } from "./config/env.js";
import { createLogger } from "./infrastructure/createLogger.js";
import type { JobWorker } from "./infrastructure/queue/jobQueue.js";

// Longer than the API's: a running job gets time to finish. One still
// running after this is picked up again by another worker (BullMQ notices
// the stopped job) and restarts from the beginning.
const SHUTDOWN_TIMEOUT_MS = 30_000;

const start = async (): Promise<void> => {
  const config = createConfig(createEnv());
  const container = createContainer(config);
  const { database, redis, logger } = container.infrastructure;

  await database.healthCheck();

  const workers: JobWorker[] = [];

  if (workers.length === 0) {
    logger.info("Worker has no background jobs to run yet, stopping");

    await Promise.all([database.close(), redis.close()]);

    return;
  }

  logger.info("Worker started", {
    queues: workers.length,
    concurrency: config.worker.concurrency,
    environment: config.app.environment,
  });

  let isShuttingDown = false;

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;

    logger.info("Worker shutdown started", { signal });

    setTimeout(() => {
      logger.error("Worker shutdown timed out, forcing exit", {
        timeoutMs: SHUTDOWN_TIMEOUT_MS,
      });

      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS).unref();

    try {
      // Waits for running jobs before closing the connections they use.
      await Promise.all(workers.map((worker) => worker.close()));
      await Promise.all([database.close(), redis.close()]);

      logger.info("Worker stopped successfully");

      process.exit(0);
    } catch (error) {
      logger.error("Failed during worker shutdown", { error });

      process.exit(1);
    }
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });

  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
};

start().catch((error: unknown) => {
  createLogger({ level: "error" }).error("Worker failed to start", { error });

  process.exit(1);
});
