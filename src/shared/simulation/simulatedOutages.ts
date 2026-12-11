import type { Redis } from "../../infrastructure/redis/redis.js";

// Switches that take a simulated outside service down (the payment
// provider, the email server), to see what the app does while one is:
// every try fails, jobs go to the dead-letter queue, and the redrive job
// sends them again once the switch is off.
//
// Kept in Redis, so every worker sees the same switch, and it is turned on
// and off while everything runs, with no restart:
//   npm run outage -- payments on
//   npm run outage -- payments off

export const OUTAGE_SERVICES = ["payments", "emails"] as const;

export type OutageService = (typeof OUTAGE_SERVICES)[number];

export const isOutageService = (value: unknown): value is OutageService =>
  OUTAGE_SERVICES.includes(value as OutageService);

export type SimulatedOutages = {
  isDown(service: OutageService): Promise<boolean>;
  set(service: OutageService, down: boolean): Promise<void>;
};

const keyOf = (service: OutageService) => `simulated-outage:${service}`;

export const createSimulatedOutages = ({
  redis,
}: {
  redis: Redis;
}): SimulatedOutages => ({
  isDown: async (service) =>
    (await redis.sendCommand(["EXISTS", keyOf(service)])) === 1,

  set: async (service, down) => {
    await redis.sendCommand(
      down ? ["SET", keyOf(service), "1"] : ["DEL", keyOf(service)],
    );
  },
});
