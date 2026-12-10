import { randomUUID } from "node:crypto";
import { Queue, type JobsOptions } from "bullmq";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Logger } from "../../infrastructure/createLogger.js";
import {
  createJobQueue,
  PermanentJobError,
  startJobWorker,
  type DeadLetter,
  type DeadLetterOptions,
  type JobContext,
} from "../../infrastructure/queue/jobQueue.js";
import { createTestConfig } from "../helpers/createTestConfig.js";
import { createTestLogger } from "../helpers/createTestLogger.js";

// Runs real BullMQ workers against the test queue Redis. Every test has
// queues of its own, removed afterwards.

const { url } = createTestConfig().queue;

type Data = { orderId: string };

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  // Newest first: workers stop before their queues are removed.
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups.length = 0;
});

const uniqueName = () => `test-${randomUUID()}`;

const queueFor = <D>(name: string, jobOptions: JobsOptions = {}) => {
  const queue = createJobQueue<D>({
    name,
    url,
    logger: createTestLogger(),
    jobOptions,
  });
  cleanups.push(async () => {
    await queue.clear();
    await queue.close();
  });
  return queue;
};

const startWorker = <D>(
  name: string,
  process: (data: D, context: JobContext) => Promise<void>,
  {
    deadLetter,
    logger = createTestLogger(),
  }: { deadLetter?: DeadLetterOptions<D>; logger?: Logger } = {},
) => {
  const worker = startJobWorker<D>({
    name,
    url,
    concurrency: 1,
    logger,
    process,
    ...(deadLetter && { deadLetter }),
  });
  cleanups.push(() => worker.close());
  return worker;
};

// BullMQ's own view of a queue, to check what it holds.
const inspect = (name: string) => {
  const queue = new Queue(name, { connection: { url } });
  cleanups.push(() => queue.close());
  return queue;
};

const waitUntil = async (check: () => boolean | Promise<boolean>) => {
  const deadline = Date.now() + 5_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("Timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const retried = (attempts: number): JobsOptions => ({
  attempts,
  backoff: { type: "fixed", delay: 10 },
});

const job = { orderId: "order-1" };

describe("startJobWorker", () => {
  it("retries a failing job until it succeeds", async () => {
    const name = uniqueName();
    const queue = queueFor<Data>(name, retried(3));
    const deadLetterQueue = queueFor<DeadLetter<Data>>(`${name}-dead-letter`);
    const onDead = vi.fn(async () => {});
    const contexts: JobContext[] = [];

    startWorker<Data>(
      name,
      async (_data, context) => {
        contexts.push(context);
        if (context.attempt < 3) throw new Error("Provider unreachable");
      },
      { deadLetter: { queue: deadLetterQueue, onDead } },
    );
    await queue.add("job-1", job);

    await waitUntil(() => contexts.length === 3);
    expect(contexts).toEqual([
      { attempt: 1, isFinalAttempt: false },
      { attempt: 2, isFinalAttempt: false },
      { attempt: 3, isFinalAttempt: true },
    ]);
    await sleep(100);
    expect(onDead).not.toHaveBeenCalled();
  });

  it("sends a job to the dead-letter queue after its last try", async () => {
    const name = uniqueName();
    const queue = queueFor<Data>(name, retried(2));
    const deadLetterName = `${name}-dead-letter`;
    const deadLetterQueue = queueFor<DeadLetter<Data>>(deadLetterName);
    const onDead = vi.fn(async () => {});
    const process = vi.fn(async () => {
      throw new Error("Provider unreachable");
    });

    startWorker<Data>(name, process, {
      deadLetter: { queue: deadLetterQueue, onDead },
    });
    await queue.add("job-1", job);

    const deadLetters = inspect(deadLetterName);
    await waitUntil(async () => (await deadLetters.getJob("job-1")) != null);

    expect(process).toHaveBeenCalledTimes(2);
    // Recorded where it can't be lost, then dead-lettered under the same id.
    expect(onDead).toHaveBeenCalledExactlyOnceWith(
      job,
      expect.objectContaining({ message: "Provider unreachable" }),
    );
    expect((await deadLetters.getJob("job-1"))?.data).toEqual({
      data: job,
      error: "Provider unreachable",
      attempts: 2,
      deadAt: expect.any(String),
    });
  });

  it("dead-letters a job at once when retrying can't help", async () => {
    const name = uniqueName();
    const queue = queueFor<Data>(name, retried(5));
    const deadLetterName = `${name}-dead-letter`;
    const deadLetterQueue = queueFor<DeadLetter<Data>>(deadLetterName);
    const process = vi.fn(async () => {
      throw new PermanentJobError("Payment attempt not found");
    });

    startWorker<Data>(name, process, {
      deadLetter: { queue: deadLetterQueue },
    });
    await queue.add("job-1", job);

    const deadLetters = inspect(deadLetterName);
    await waitUntil(async () => (await deadLetters.getJob("job-1")) != null);

    expect(process).toHaveBeenCalledTimes(1);
    expect((await deadLetters.getJob("job-1"))?.data).toMatchObject({
      error: "Payment attempt not found",
      attempts: 1,
    });
  });

  it("logs, and doesn't dead-letter, when recording the failure fails", async () => {
    const name = uniqueName();
    const queue = queueFor<Data>(name, retried(1));
    const deadLetterName = `${name}-dead-letter`;
    const deadLetterQueue = queueFor<DeadLetter<Data>>(deadLetterName);
    const logger = createTestLogger();

    startWorker<Data>(
      name,
      async () => {
        throw new Error("Provider unreachable");
      },
      {
        logger,
        deadLetter: {
          queue: deadLetterQueue,
          onDead: async () => {
            throw new Error("Database down");
          },
        },
      },
    );
    await queue.add("job-1", job);

    await waitUntil(() => vi.mocked(logger.error).mock.calls.length > 0);
    expect(logger.error).toHaveBeenCalledWith(
      "Failed to send a job to the dead-letter queue",
      expect.objectContaining({ jobId: "job-1" }),
    );
    // Its row isn't marked dead, so the outbox relay finds it later.
    expect(await inspect(deadLetterName).getJob("job-1")).toBeUndefined();
  });
});

describe("createJobQueue", () => {
  it("adds a job id once, and again after it is removed", async () => {
    const name = uniqueName();
    const queue = queueFor<Data>(name);
    const counts = inspect(name);
    const waiting = async () => (await counts.getJobCounts("wait")).wait;

    await queue.add("job-1", job);
    await queue.add("job-1", job);
    expect(await waiting()).toBe(1);

    await queue.remove("job-1");
    expect(await waiting()).toBe(0);

    await queue.add("job-1", job);
    expect(await waiting()).toBe(1);
  });

  it("runs a scheduled job again and again, once per run", async () => {
    const name = uniqueName();
    const queue = queueFor<Data>(name);
    const runs: Data[] = [];

    // Every worker sets the schedule up when it starts: still one schedule.
    await queue.schedule("expire-orders", 100, job);
    await queue.schedule("expire-orders", 100, job);
    startWorker<Data>(name, async (data) => {
      runs.push(data);
    });

    await waitUntil(() => runs.length >= 3);
    expect(runs.every((data) => data.orderId === job.orderId)).toBe(true);
    expect(await inspect(name).getJobSchedulersCount()).toBe(1);
  });
});
