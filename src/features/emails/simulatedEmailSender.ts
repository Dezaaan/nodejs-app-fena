import { Readable } from "node:stream";

import type { FileStorage } from "../../infrastructure/storage/fileStorage.js";
import type { EmailSender } from "./emailSender.js";

// Stands in for an email service: it takes a moment to answer and
// sometimes fails, as a real one does now and then. Instead of delivering,
// it writes each email to the file storage as email-<id>.eml, which any
// email client opens.
//
// While its outage switch is on (npm run outage -- emails on), every try
// fails, as a server that is down.
//
// Unlike a declined payment, a failure here is temporary: each try fails
// at random, so trying again usually works. Sending the same email twice
// writes the same file again, so it is never delivered twice.

export type SimulatedEmailSenderOptions = {
  storage: FileStorage;
  from: string;
  // The share of tries that fail, from 0 to 1.
  failureRate: number;
  minLatencyMs?: number;
  maxLatencyMs?: number;
  // Whether the outage switch is on.
  isDown?: () => Promise<boolean>;
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
};

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

// A header's value must stay on one line.
const oneLine = (value: string) => value.replace(/[\r\n]+/g, " ");

export const emailFileKey = (id: string) => `email-${id}.eml`;

export const createSimulatedEmailSender = ({
  storage,
  from,
  failureRate,
  minLatencyMs = 100,
  maxLatencyMs = 500,
  isDown = () => Promise.resolve(false),
  random = Math.random,
  sleep = defaultSleep,
  now = () => new Date(),
}: SimulatedEmailSenderOptions): EmailSender => ({
  send: async ({ id, to, subject, text }) => {
    if (await isDown()) {
      throw new Error("Email server unavailable");
    }

    await sleep(
      Math.round(minLatencyMs + random() * (maxLatencyMs - minLatencyMs)),
    );

    if (random() < failureRate) {
      throw new Error("Email server unavailable");
    }

    const headers = [
      `From: ${oneLine(from)}`,
      `To: ${oneLine(to)}`,
      `Subject: ${oneLine(subject)}`,
      `Date: ${now().toUTCString()}`,
      `Message-ID: <${id}@orders.local>`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: 8bit",
    ];
    // Email lines end in CRLF.
    const content = [...headers, "", ...text.split("\n")].join("\r\n");

    await storage.write(emailFileKey(id), Readable.from([content]));
  },

  isAvailable: async () => !(await isDown()),
});
