import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { EmailMessage } from "../../features/emails/emailSender.js";
import {
  createSimulatedEmailSender,
  emailFileKey,
} from "../../features/emails/simulatedEmailSender.js";
import {
  createLocalFileStorage,
  type FileStorage,
} from "../../infrastructure/storage/fileStorage.js";

const MESSAGE: EmailMessage = {
  id: "5d0f6a2e-6c1b-4f43-9a51-0c2f0e6b1a77",
  to: "oliver.bennett@example.com",
  subject: "Your order is confirmed",
  text: "Thank you for your order.\nTotal: £35.99",
};

const SENT_AT = new Date("2026-12-10T15:30:00Z");

describe("simulated email sender", () => {
  let directory: string;
  let storage: FileStorage;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "email-sender-test-"));
    storage = createLocalFileStorage({ directory });
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  // `random` answers with each of `values` in turn: the first picks the
  // latency, the second decides whether the try fails.
  const senderWith = (failureRate: number, ...values: number[]) =>
    createSimulatedEmailSender({
      storage,
      from: "orders@example.com",
      failureRate,
      random: () => values.shift() ?? 0,
      sleep: async () => {},
      now: () => SENT_AT,
    });

  const readEmail = async (id: string) => {
    const file = await storage.open(emailFileKey(id));

    return file && text(file.stream);
  };

  it("writes the email as an .eml file, lines ending in CRLF", async () => {
    await senderWith(0).send(MESSAGE);

    expect(await readEmail(MESSAGE.id)).toBe(
      [
        "From: orders@example.com",
        "To: oliver.bennett@example.com",
        "Subject: Your order is confirmed",
        "Date: Thu, 10 Dec 2026 15:30:00 GMT",
        `Message-ID: <${MESSAGE.id}@orders.local>`,
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=utf-8",
        "Content-Transfer-Encoding: 8bit",
        "",
        "Thank you for your order.",
        "Total: £35.99",
      ].join("\r\n"),
    );
  });

  it("fails a try at the given rate, writing nothing", async () => {
    const sender = senderWith(0.1, 0, 0.05);

    await expect(sender.send(MESSAGE)).rejects.toThrow(
      "Email server unavailable",
    );
    expect(await readdir(directory)).toEqual([]);
  });

  it("lets a later try of the same email through", async () => {
    // The first try draws 0.05 (fails), the second 0.5 (goes through).
    const sender = senderWith(0.1, 0, 0.05, 0, 0.5);

    await expect(sender.send(MESSAGE)).rejects.toThrow();
    await sender.send(MESSAGE);

    expect(await readEmail(MESSAGE.id)).toContain("Total: £35.99");
  });

  it("keeps one copy of an email sent twice", async () => {
    const sender = senderWith(0);

    await sender.send(MESSAGE);
    await sender.send(MESSAGE);

    expect(await readdir(directory)).toEqual([emailFileKey(MESSAGE.id)]);
  });

  it("keeps a header on one line", async () => {
    await senderWith(0).send({
      ...MESSAGE,
      subject: "Your order\r\nBcc: someone@example.com",
    });

    const email = await readEmail(MESSAGE.id);

    expect(email).toContain("Subject: Your order Bcc: someone@example.com\r\n");
    expect(email).not.toMatch(/^Bcc:/m);
  });

  it("takes no email while its outage switch is on", async () => {
    let down = true;
    const sender = createSimulatedEmailSender({
      storage,
      from: "orders@example.com",
      failureRate: 0,
      isDown: async () => down,
      sleep: async () => {},
      now: () => SENT_AT,
    });

    await expect(sender.send(MESSAGE)).rejects.toThrow(
      "Email server unavailable",
    );
    expect(await readdir(directory)).toEqual([]);

    down = false;
    await sender.send(MESSAGE);
    expect(await readEmail(MESSAGE.id)).toContain("Total: £35.99");
  });
});
