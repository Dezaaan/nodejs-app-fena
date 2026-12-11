import { describe, expect, it, vi } from "vitest";

import { createMaintenanceFeature } from "../../features/maintenance/maintenance.feature.js";
import type { OrdersService } from "../../features/orders/orders.service.js";
import { createTestLogger } from "../helpers/createTestLogger.js";

// The maintenance tasks, with the work they start replaced by fakes.

const createTasks = () => {
  const work = {
    expireOverdueOrders: vi.fn(async () => 0),
    relayPayments: vi.fn(async () => 0),
    relayEmails: vi.fn(async () => 0),
    redrivePayments: vi.fn(async () => 0),
    redriveEmails: vi.fn(async () => 0),
  };

  const { tasks } = createMaintenanceFeature({
    logger: createTestLogger(),
    queueUrl: "redis://localhost:6380/15",
    ordersService: {
      expireOverdueOrders: work.expireOverdueOrders,
    } as unknown as OrdersService,
    paymentsRelay: { relay: work.relayPayments },
    emailsRelay: { relay: work.relayEmails },
    paymentsRedrive: { redrive: work.redrivePayments },
    emailsRedrive: { redrive: work.redriveEmails },
  });

  const run = (name: string) => tasks.find((task) => task.name === name)!.run();

  return { tasks, work, run };
};

describe("maintenance tasks", () => {
  it("expires orders every 30 seconds", async () => {
    const { tasks, work, run } = createTasks();

    await run("expire-orders");

    expect(work.expireOverdueOrders).toHaveBeenCalledOnce();
    expect(tasks.find((task) => task.name === "expire-orders")!.everyMs).toBe(
      30_000,
    );
  });

  it("relays both payments and emails every 30 seconds", async () => {
    const { tasks, work, run } = createTasks();

    await run("outbox-relay");

    expect(work.relayPayments).toHaveBeenCalledOnce();
    expect(work.relayEmails).toHaveBeenCalledOnce();
    expect(tasks.find((task) => task.name === "outbox-relay")!.everyMs).toBe(
      30_000,
    );
  });

  it("relays emails even when relaying payments fails, then fails", async () => {
    const { work, run } = createTasks();
    work.relayPayments.mockRejectedValueOnce(new Error("Database unavailable"));

    await expect(run("outbox-relay")).rejects.toThrow("Database unavailable");

    expect(work.relayEmails).toHaveBeenCalledOnce();
  });

  it("sends dead payments and dead emails again every minute", async () => {
    const { tasks, work, run } = createTasks();

    await run("redrive-payments");
    await run("redrive-emails");

    expect(work.redrivePayments).toHaveBeenCalledOnce();
    expect(work.redriveEmails).toHaveBeenCalledOnce();
    expect(
      tasks
        .filter((task) => task.name.startsWith("redrive-"))
        .map((task) => task.everyMs),
    ).toEqual([60_000, 60_000]);
  });
});
