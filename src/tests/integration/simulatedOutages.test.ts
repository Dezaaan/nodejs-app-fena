import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createRedis } from "../../infrastructure/redis/redis.js";
import { createSimulatedOutages } from "../../shared/simulation/simulatedOutages.js";
import { createTestConfig } from "../helpers/createTestConfig.js";
import { createTestLogger } from "../helpers/createTestLogger.js";

// The outage switches against the test Redis, as the outage script and
// the workers use them.

const redis = createRedis(createTestConfig().redis, createTestLogger());
const outages = createSimulatedOutages({ redis });

beforeAll(async () => {
  await redis.connect();
});

beforeEach(async () => {
  await outages.set("payments", false);
  await outages.set("emails", false);
});

afterAll(async () => {
  await outages.set("payments", false);
  await outages.set("emails", false);
  await redis.close();
});

describe("simulated outages", () => {
  it("are off until turned on", async () => {
    expect(await outages.isDown("payments")).toBe(false);
    expect(await outages.isDown("emails")).toBe(false);
  });

  it("takes one service down, not the other", async () => {
    await outages.set("payments", true);

    expect(await outages.isDown("payments")).toBe(true);
    expect(await outages.isDown("emails")).toBe(false);
  });

  it("brings the service back when turned off", async () => {
    await outages.set("emails", true);
    await outages.set("emails", false);

    expect(await outages.isDown("emails")).toBe(false);
  });

  it("is seen by another connection, as a worker sees the script's", async () => {
    const other = createRedis(createTestConfig().redis, createTestLogger());
    await other.connect();

    await outages.set("payments", true);

    expect(
      await createSimulatedOutages({ redis: other }).isDown("payments"),
    ).toBe(true);
    await other.close();
  });
});
