import { Queue, Worker, type JobsOptions } from "bullmq";

import type { Logger } from "../createLogger.js";

// Background jobs run by BullMQ on the queue Redis (QUEUE_REDIS_URL). The
// API adds jobs; a separate worker process (src/worker.ts) runs them, so a
// long job never slows down requests, and a crash or deploy in the middle
// of one only means it is retried.

export type JobQueue<Data> = {
  // Adding a job with the id of one already queued does nothing.
  add(jobId: string, data: Data): Promise<void>;

  // Removes every job, for tests.
  clear(): Promise<void>;

  close(): Promise<void>;
};

export type JobContext = {
  // 1 for the first try.
  attempt: number;
  // No retry follows if this attempt fails.
  isFinalAttempt: boolean;
};

export type JobWorker = {
  // Stops taking jobs and waits for the ones running to finish.
  close(): Promise<void>;
};

// A job is added within a request, so it must not wait for a Redis that is
// down: the request fails instead and the user can try again.
const ADD_TIMEOUT_MS = 5_000;

// During an outage every reconnect attempt fails; one log line per this
// period is enough to show it.
const ERROR_LOG_INTERVAL_MS = 30_000;

const createErrorLogger = (logger: Logger, message: string, queue: string) => {
  let lastLoggedAt = 0;

  return (error: unknown) => {
    const now = Date.now();

    if (now - lastLoggedAt >= ERROR_LOG_INTERVAL_MS) {
      lastLoggedAt = now;
      logger.error(message, { queue, error });
    }
  };
};

const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;

  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Timed out after ${ms} ms`));
    }, ms);
  });

  return Promise.race([promise, timeout]).finally(() => {
    clearTimeout(timer);
  });
};

type CreateJobQueueOptions = {
  name: string;
  url: string;
  logger: Logger;
  jobOptions: JobsOptions;
};

// The connection opens on the first job, so scripts and tests that never add
// one don't need the queue Redis.
export const createJobQueue = <Data>({
  name,
  url,
  logger,
  jobOptions,
}: CreateJobQueueOptions): JobQueue<Data> => {
  let queue: Queue | null = null;

  const getQueue = (): Queue => {
    if (!queue) {
      queue = new Queue(name, {
        // Commands fail at once while disconnected instead of waiting.
        connection: { url, enableOfflineQueue: false },
        defaultJobOptions: jobOptions,
      });

      queue.on(
        "error",
        createErrorLogger(logger, "Job queue connection error", name),
      );
    }

    return queue;
  };

  return {
    add: async (jobId, data) => {
      await withTimeout(getQueue().add(name, data, { jobId }), ADD_TIMEOUT_MS);
    },

    clear: async () => {
      await getQueue().obliterate({ force: true });
    },

    close: async () => {
      await queue?.close();
    },
  };
};

type StartJobWorkerOptions<Data> = {
  name: string;
  url: string;
  concurrency: number;
  logger: Logger;
  process: (data: Data, context: JobContext) => Promise<void>;
};

export const startJobWorker = <Data>({
  name,
  url,
  concurrency,
  logger,
  process,
}: StartJobWorkerOptions<Data>): JobWorker => {
  const worker = new Worker<Data>(
    name,
    async (job) => {
      // attemptsMade counts the attempts that already failed.
      const attempt = job.attemptsMade + 1;

      await process(job.data, {
        attempt,
        isFinalAttempt: attempt >= (job.opts.attempts ?? 1),
      });
    },
    {
      // A worker waits for jobs with blocking commands, which must be
      // allowed to wait as long as Redis is down.
      connection: { url, maxRetriesPerRequest: null },
      concurrency,
    },
  );

  worker.on("failed", (job, error) => {
    logger.warn("Job attempt failed", {
      queue: name,
      jobId: job?.id,
      attempt: job?.attemptsMade,
      error,
    });
  });

  worker.on(
    "error",
    createErrorLogger(logger, "Job worker connection error", name),
  );

  return {
    close: () => worker.close(),
  };
};
