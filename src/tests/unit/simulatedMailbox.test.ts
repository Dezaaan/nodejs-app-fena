import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createSimulatedEmailSender } from "../../features/emails/simulatedEmailSender.js";
import { createSimulatedMailbox } from "../../features/emails/simulatedMailbox.js";
import {
  createLocalFileStorage,
  type FileStorage,
} from "../../infrastructure/storage/fileStorage.js";

describe("simulated mailbox", () => {
  let directory: string;
  let storage: FileStorage;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "mailbox-test-"));
    storage = createLocalFileStorage({ directory });
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("reads back what the simulated server was sent", async () => {
    const sender = createSimulatedEmailSender({
      storage,
      from: "orders@example.com",
      failureRate: 0,
      sleep: async () => {},
    });
    const text = "Hello,\n\nTotal paid: £35.99\n\nSubject: not a header";

    await sender.send({
      id: "email-1",
      to: "oliver.bennett@example.com",
      subject: "Order #DF48DB12 confirmed",
      text,
    });

    expect(await createSimulatedMailbox({ storage }).read("email-1")).toEqual({
      from: "orders@example.com",
      to: "oliver.bennett@example.com",
      subject: "Order #DF48DB12 confirmed",
      text,
    });
  });

  it("has nothing for an email the server never got", async () => {
    expect(await createSimulatedMailbox({ storage }).read("email-2")).toBe(
      null,
    );
  });
});
