import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createLocalFileStorage,
  type FileStorage,
} from "../../infrastructure/storage/fileStorage.js";

async function* chunks(...parts: string[]): AsyncGenerator<string> {
  for (const part of parts) {
    yield part;
  }
}

describe("local file storage", () => {
  let directory: string;
  let storage: FileStorage;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "file-storage-test-"));
    // A directory that doesn't exist yet: the first write creates it.
    storage = createLocalFileStorage({
      directory: path.join(directory, "files"),
    });
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("writes chunks and reads the file back", async () => {
    const size = await storage.write("a.csv", chunks("héllo ", "world"));
    const file = await storage.open("a.csv");

    expect(size).toBe(Buffer.byteLength("héllo world"));
    expect(file?.size).toBe(size);
    expect(await text(file!.stream)).toBe("héllo world");
  });

  it("leaves no file behind when writing fails", async () => {
    async function* failing(): AsyncGenerator<string> {
      yield "partial";
      throw new Error("source failed");
    }

    await expect(storage.write("b.csv", failing())).rejects.toThrow(
      "source failed",
    );

    expect(await storage.open("b.csv")).toBeNull();
    expect(await readdir(path.join(directory, "files"))).toEqual([]);
  });

  it("returns null for a missing file and removes files", async () => {
    expect(await storage.open("missing.csv")).toBeNull();

    await storage.write("c.csv", chunks("data"));
    await storage.remove("c.csv");
    await storage.remove("c.csv");

    expect(await storage.open("c.csv")).toBeNull();
  });

  it("rejects keys that could reach outside the directory", async () => {
    await expect(storage.open("../secret")).rejects.toThrow("Invalid file key");
    await expect(storage.write("a/b.csv", chunks("x"))).rejects.toThrow(
      "Invalid file key",
    );
  });
});
