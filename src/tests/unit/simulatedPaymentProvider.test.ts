import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import type { ChargeRequest } from "../../features/payments/paymentProvider.js";
import { createSimulatedPaymentProvider } from "../../features/payments/simulatedPaymentProvider.js";

const request = (idempotencyKey = randomUUID()): ChargeRequest => ({
  idempotencyKey,
  orderId: randomUUID(),
  amountMinor: 1200,
  currency: "GBP",
});

const providerWith = (failureRate: number) =>
  createSimulatedPaymentProvider({
    failureRate,
    minLatencyMs: 0,
    maxLatencyMs: 0,
    sleep: async () => {},
  });

describe("simulated payment provider", () => {
  it("gives the same answer for the same key", async () => {
    const provider = providerWith(0.5);
    const keys = Array.from({ length: 20 }, () => randomUUID());

    const first = await Promise.all(
      keys.map((key) => provider.charge(request(key))),
    );
    const again = await Promise.all(
      keys.map((key) => providerWith(0.5).charge(request(key))),
    );

    expect(again).toEqual(first);
  });

  it("succeeds with a reference when nothing is declined", async () => {
    const result = await providerWith(0).charge(request());

    expect(result).toEqual({
      outcome: "succeeded",
      reference: expect.stringMatching(/^sim_ch_[0-9a-f]{24}$/),
    });
  });

  it("declines with a reason when everything is", async () => {
    const result = await providerWith(1).charge(request());

    expect(result).toEqual({
      outcome: "declined",
      reason: expect.any(String),
    });
  });

  it("declines about the share of charges it is set to", async () => {
    const provider = providerWith(0.15);
    const results = await Promise.all(
      Array.from({ length: 4000 }, () => provider.charge(request())),
    );

    const declined = results.filter(
      (result) => result.outcome === "declined",
    ).length;

    // 600 expected; 4 standard deviations (about 90) either way.
    expect(declined).toBeGreaterThan(510);
    expect(declined).toBeLessThan(690);
  });

  it("waits between the shortest and the longest latency", async () => {
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
    const provider = createSimulatedPaymentProvider({
      failureRate: 0,
      minLatencyMs: 500,
      maxLatencyMs: 2000,
      sleep,
    });

    await Promise.all(
      Array.from({ length: 50 }, () => provider.charge(request())),
    );

    for (const [ms] of sleep.mock.calls) {
      expect(ms).toBeGreaterThanOrEqual(500);
      expect(ms).toBeLessThanOrEqual(2000);
    }
  });

  describe("refunds", () => {
    const refund = (idempotencyKey = randomUUID()) => ({
      idempotencyKey,
      chargeReference: "sim_ch_123",
      amountMinor: 1200,
      currency: "GBP" as const,
    });

    it("accepts every refund, even when it declines every charge", async () => {
      const provider = providerWith(1);

      await expect(provider.refund(refund())).resolves.toEqual({
        reference: expect.stringMatching(/^sim_re_[0-9a-f]{24}$/),
      });
    });

    it("gives the same reference for the same key", async () => {
      const provider = providerWith(0);
      const key = randomUUID();

      const first = await provider.refund(refund(key));
      const again = await provider.refund(refund(key));
      const other = await provider.refund(refund());

      expect(again).toEqual(first);
      expect(other).not.toEqual(first);
    });
  });

  it("gives no answer while its outage switch is on", async () => {
    let down = true;
    const provider = createSimulatedPaymentProvider({
      failureRate: 0,
      minLatencyMs: 0,
      maxLatencyMs: 0,
      isDown: async () => down,
      sleep: async () => {},
    });
    const key = randomUUID();

    await expect(provider.charge(request(key))).rejects.toThrow(
      "Payment provider unavailable",
    );

    down = false;
    await expect(provider.charge(request(key))).resolves.toMatchObject({
      outcome: "succeeded",
    });
  });
});
