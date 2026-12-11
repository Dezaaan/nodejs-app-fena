import { createHash } from "node:crypto";

import type { PaymentProvider } from "./paymentProvider.js";

// Stands in for a real provider: it takes a while to answer and declines
// some charges. Refunds are always accepted.
//
// While its outage switch is on (npm run outage -- payments on), it gives
// no answer at all, as a provider that is down.
//
// The answer is worked out from the idempotency key, so asking again with
// the same key gives the same answer, from any worker and after a restart,
// with nothing stored: the same promise a real provider's idempotency
// makes. The key is a random UUID, so which charges are declined is random.

const DECLINE_REASONS = [
  "Card declined",
  "Insufficient funds",
  "Card expired",
] as const;

export type SimulatedPaymentProviderOptions = {
  // The share of charges declined, from 0 to 1.
  failureRate: number;
  minLatencyMs: number;
  maxLatencyMs: number;
  // Whether the outage switch is on.
  isDown?: () => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
};

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

// A number from 0 (included) to 1 (excluded), read from 4 bytes of a hash.
const fraction = (digest: Buffer, offset: number) =>
  digest.readUInt32BE(offset) / 2 ** 32;

export const createSimulatedPaymentProvider = ({
  failureRate,
  minLatencyMs,
  maxLatencyMs,
  isDown = () => Promise.resolve(false),
  sleep = defaultSleep,
}: SimulatedPaymentProviderOptions): PaymentProvider => {
  // A provider that is down answers neither charges nor refunds.
  const answerLater = async () => {
    if (await isDown()) {
      throw new Error("Payment provider unavailable");
    }

    await sleep(
      Math.round(minLatencyMs + Math.random() * (maxLatencyMs - minLatencyMs)),
    );
  };

  return {
    charge: async ({ idempotencyKey }) => {
      const digest = createHash("sha256").update(idempotencyKey).digest();

      await answerLater();

      if (fraction(digest, 0) < failureRate) {
        return {
          outcome: "declined",
          reason: DECLINE_REASONS[digest[4]! % DECLINE_REASONS.length]!,
        };
      }

      return {
        outcome: "succeeded",
        reference: `sim_ch_${digest.toString("hex", 8, 20)}`,
      };
    },

    refund: async ({ idempotencyKey }) => {
      const digest = createHash("sha256").update(idempotencyKey).digest();

      await answerLater();

      return { reference: `sim_re_${digest.toString("hex", 8, 20)}` };
    },

    isAvailable: async () => !(await isDown()),
  };
};
