// Runs background jobs, started apart from the API, so a slow job never
// slows down requests.
//
// Each queue has its own consumer, and a process runs the ones named when
// it starts, so each queue's workers scale on their own:
//   node dist/worker.js payments   only payments
//   node dist/worker.js emails     only emails
//   node dist/worker.js maintenance  only the scheduled maintenance jobs
//   node dist/worker.js            every queue (handy on one machine)
import type { AppContainer } from "./app/container.types.js";
import { createContainer } from "./app/container.js";
import { createConfig } from "./config/config.js";
import { createEnv } from "./config/env.js";
import { createLogger } from "./infrastructure/createLogger.js";
import type { JobWorker } from "./infrastructure/queue/jobQueue.js";

// Longer than the API's: a running job gets time to finish. One still
// running after this is picked up again by another worker (BullMQ notices
// the stopped job) and restarts from the beginning.
const SHUTDOWN_TIMEOUT_MS = 30_000;

const CONSUMERS: Record<
  string,
  (container: AppContainer) => JobWorker | Promise<JobWorker>
> = {
  payments: (container) => container.features.payments.startConsumer(),
  emails: (container) => container.features.emails.startConsumer(),
  maintenance: (container) => container.features.maintenance.startConsumer(),
};

// The queues named on the command line, or all of them.
const chooseQueues = (names: string[]): string[] => {
  const unknown = names.filter((name) => !(name in CONSUMERS));

  if (unknown.length > 0) {
    throw new Error(
      `Unknown queue: ${unknown.join(", ")}. Known queues: ${Object.keys(CONSUMERS).join(", ")}`,
    );
  }

  return names.length > 0 ? [...new Set(names)] : Object.keys(CONSUMERS);
};

const start = async (): Promise<void> => {
  const queues = chooseQueues(process.argv.slice(2));
  const config = createConfig(createEnv());
  const container = createContainer(config);
  const { database, redis, logger } = container.infrastructure;
  const { features } = container;

  await database.healthCheck();
  // The simulated payment provider and email server read their outage
  // switches from it.
  await redis.connect();

  const workers = await Promise.all(
    queues.map(async (queue) => CONSUMERS[queue]!(container)),
  );

  logger.info("Worker started", {
    queues,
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
      await Promise.all([
        database.close(),
        redis.close(),
        features.payments.close(),
        features.emails.close(),
        features.maintenance.close(),
      ]);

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
