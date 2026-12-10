import { randomUUID } from "node:crypto";

import {
  Queue,
  UnrecoverableError,
  Worker,
  type Job,
  type JobsOptions,
} from "bullmq";

import type { Logger } from "../createLogger.js";

// Background jobs run by BullMQ on the queue Redis (QUEUE_REDIS_URL). The
// API adds jobs; a separate worker process (src/worker.ts) runs them, so a
// long job never slows down requests, and a crash or deploy in the middle
// of one only means it is retried.
//
// A job that fails its last retry can go to a dead-letter queue: a queue
// nobody consumes, where failed jobs wait to be looked at or sent again
// (see startJobWorker's deadLetter).

export type JobQueue<Data> = {
  // Adding a job with the id of one already queued does nothing. That holds
  // until the job is removed: a queue whose jobs may be added again (sent
  // again from a dead-letter queue, or queued again from an outbox) removes
  // them when they finish (removeOnComplete and removeOnFail).
  add(jobId: string, data: Data): Promise<void>;

  // Removes a job that is waiting or failed; nothing if there is none.
  remove(jobId: string): Promise<void>;

  // Adds a job with `data` every `everyMs`; one worker of the queue runs
  // each. The schedule is kept in Redis, so it goes on across restarts, and
  // setting up the same schedulerId again replaces it instead of adding a
  // second one, so every worker may set it up when it starts.
  schedule(schedulerId: string, everyMs: number, data: Data): Promise<void>;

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

// Thrown by a job that retrying can't help, such as one whose row no
// longer exists: it fails at once, without its remaining retries, and goes
// to the dead-letter queue if there is one.
export class PermanentJobError extends UnrecoverableError {
  constructor(message: string) {
    super(message);
    this.name = "PermanentJobError";
  }
}

// What a dead-letter queue holds: the job as it was, and why it gave up.
export type DeadLetter<Data> = {
  data: Data;
  error: string;
  // Tries made, the last one included.
  attempts: number;
  deadAt: string;
};

export type DeadLetterOptions<Data> = {
  queue: JobQueue<DeadLetter<Data>>;
  // Records the failure where it can't be lost (the job's database row),
  // before the job is added to the dead-letter queue.
  onDead?: (data: Data, error: Error) => Promise<void>;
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

    remove: async (jobId) => {
      await withTimeout(getQueue().remove(jobId), ADD_TIMEOUT_MS);
    },

    schedule: async (schedulerId, everyMs, data) => {
      await withTimeout(
        getQueue().upsertJobScheduler(
          schedulerId,
          { every: everyMs },
          { name: schedulerId, data },
        ),
        ADD_TIMEOUT_MS,
      );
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
  // Where a job goes once it has failed for good. Without it, the job only
  // stays in this queue's failed jobs (unless it is removed on failure).
  deadLetter?: DeadLetterOptions<Data>;
};

const toError = (error: unknown) =>
  error instanceof Error ? error : new Error(String(error));

// Never throws: the job has failed either way, and its original error is
// the one to report. If recording it fails too, the job's row is still not
// done, so the outbox relay finds it later.
const sendToDeadLetter = async <Data>(
  job: Job<Data>,
  attempt: number,
  error: Error,
  { queue, onDead }: DeadLetterOptions<Data>,
  logger: Logger,
) => {
  try {
    await onDead?.(job.data, error);
    await queue.add(job.id ?? randomUUID(), {
      data: job.data,
      error: error.message,
      attempts: attempt,
      deadAt: new Date().toISOString(),
    });
    logger.error("Job failed for good, sent to the dead-letter queue", {
      queue: job.queueName,
      jobId: job.id,
      attempts: attempt,
      error,
    });
  } catch (deadLetterError) {
    logger.error("Failed to send a job to the dead-letter queue", {
      queue: job.queueName,
      jobId: job.id,
      error: deadLetterError,
      jobError: error,
    });
  }
};

export const startJobWorker = <Data>({
  name,
  url,
  concurrency,
  logger,
  process,
  deadLetter,
}: StartJobWorkerOptions<Data>): JobWorker => {
  const worker = new Worker<Data>(
    name,
    async (job) => {
      // attemptsMade counts the attempts that already failed.
      const attempt = job.attemptsMade + 1;
      const isFinalAttempt = attempt >= (job.opts.attempts ?? 1);

      try {
        await process(job.data, { attempt, isFinalAttempt });
      } catch (error) {
        const failedForGood =
          isFinalAttempt || error instanceof UnrecoverableError;

        if (failedForGood && deadLetter) {
          await sendToDeadLetter(
            job,
            attempt,
            toError(error),
            deadLetter,
            logger,
          );
        }

        throw error;
      }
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
