import { text } from "node:stream/consumers";

import type { FileStorage } from "../../infrastructure/storage/fileStorage.js";
import { emailFileKey } from "./simulatedEmailSender.js";

// Where the simulated email server delivers: the email-<id>.eml files it
// writes to the file storage. Reading one back shows exactly what was
// sent, as the customer's inbox would. A real email service keeps no such
// copy for the app to read; there, the order's page would only say the
// email was sent.

export type DeliveredEmail = {
  from: string;
  to: string;
  subject: string;
  text: string;
};

export type SimulatedMailbox = {
  // Null when the server has no email with this id.
  read(emailId: string): Promise<DeliveredEmail | null>;
};

// An .eml file: header lines, a blank line, then the body, every line
// ending in CRLF.
const parseEmail = (content: string): DeliveredEmail => {
  const blankLine = content.indexOf("\r\n\r\n");
  const head = blankLine === -1 ? content : content.slice(0, blankLine);
  const body = blankLine === -1 ? "" : content.slice(blankLine + 4);

  const headers = new Map(
    head.split("\r\n").map((line) => {
      const colon = line.indexOf(":");
      return [
        line.slice(0, colon).toLowerCase(),
        line.slice(colon + 1).trim(),
      ] as const;
    }),
  );

  return {
    from: headers.get("from") ?? "",
    to: headers.get("to") ?? "",
    subject: headers.get("subject") ?? "",
    text: body.split("\r\n").join("\n"),
  };
};

export const createSimulatedMailbox = ({
  storage,
}: {
  storage: FileStorage;
}): SimulatedMailbox => ({
  read: async (emailId) => {
    const file = await storage.open(emailFileKey(emailId));

    return file && parseEmail(await text(file.stream));
  },
});
