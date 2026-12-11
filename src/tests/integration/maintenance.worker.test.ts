import { Queue } from "bullmq";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { startMaintenanceConsumer } from "../../features/maintenance/maintenance.consumer.js";
import {
  createMaintenanceQueue,
  MAINTENANCE_QUEUE,
} from "../../features/maintenance/maintenance.queue.js";
import type {
  MaintenanceJob,
  MaintenanceTask,
} from "../../features/maintenance/maintenance.types.js";
import type { JobWorker } from "../../infrastructure/queue/jobQueue.js";
import { createTestConfig } from "../helpers/createTestConfig.js";
import { createTestLogger } from "../helpers/createTestLogger.js";

// A real maintenance worker against the test queue Redis, with tasks the
// test controls on short timers.

const { url } = createTestConfig().queue;

// Seen from outside, to read the schedules and clear them.
const maintenanceQueue = new Queue<MaintenanceJob>(MAINTENANCE_QUEUE, {
  connection: { url },
});

const cleanups: (() => Promise<void>)[] = [];

beforeEach(async () => {
  await maintenanceQueue.obliterate({ force: true });
});

afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups.length = 0;
  await maintenanceQueue.obliterate({ force: true });
});

afterAll(async () => {
  await maintenanceQueue.close();
});

const start = async (tasks: MaintenanceTask[]): Promise<JobWorker> => {
  const logger = createTestLogger();
  const queue = createMaintenanceQueue({ url, logger });
  const worker = await startMaintenanceConsumer({ url, logger, queue, tasks });

  cleanups.push(async () => {
    await worker.close();
    await queue.close();
  });

  return worker;
};

const task = (name: string, everyMs = 100) => ({
  name,
  everyMs,
  run: vi.fn(async () => {}),
});

describe("maintenance worker", () => {
  it("sets up a schedule for each task", async () => {
    await start([task("expire-orders", 30_000), task("redrive", 60_000)]);

    const schedules = await maintenanceQueue.getJobSchedulers();

    expect(
      schedules
        .map(({ key, every }) => ({ key, every }))
        .sort((a, b) => a.key.localeCompare(b.key)),
    ).toEqual([
      { key: "expire-orders", every: 30_000 },
      { key: "redrive", every: 60_000 },
    ]);
  });

  it("keeps one schedule per task however many workers start", async () => {
    await start([task("expire-orders", 30_000)]);
    await start([task("expire-orders", 30_000)]);

    expect(await maintenanceQueue.getJobSchedulersCount()).toBe(1);
  });

  it("runs each task on its timer", async () => {
    const often = task("often", 100);

    await start([often]);

    await vi.waitFor(
      () => expect(often.run.mock.calls.length).toBeGreaterThanOrEqual(3),
      {
        timeout: 5_000,
      },
    );
  });

  it("goes on running a task after a run fails", async () => {
    const failing = task("failing", 100);
    failing.run.mockRejectedValueOnce(new Error("Database unavailable"));

    await start([failing]);

    await vi.waitFor(() => expect(failing.run).toHaveBeenCalledTimes(3), {
      timeout: 5_000,
    });
  });

  it("runs each tick once with two workers", async () => {
    // Each worker counts its own runs; together they make one per tick.
    const first = task("tick", 200);
    const second = task("tick", 200);

    await start([first]);
    await start([second]);

    await new Promise((resolve) => setTimeout(resolve, 1_500));

    const runs = first.run.mock.calls.length + second.run.mock.calls.length;
    // About 1500 / 200 ticks; never both workers on each tick.
    expect(runs).toBeGreaterThanOrEqual(4);
    expect(runs).toBeLessThanOrEqual(9);
  });
});
