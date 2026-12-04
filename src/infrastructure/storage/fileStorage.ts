import { randomUUID } from "node:crypto";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";

export type StoredFile = {
  stream: Readable;
  size: number;
};

// Files written by background jobs and downloaded by users. Keys are plain
// names such as "3f2b8c1e-....csv".
//
// The implementation below keeps files in a local directory, which every
// app copy and worker must share (one Docker volume). Across several
// machines, an S3 implementation of this type takes its place.
export type FileStorage = {
  // Writes the chunks as they arrive, so memory use stays flat however
  // large the file is. Readers never see a half-written file: it appears
  // under `key` only once complete. Returns the size in bytes.
  write(key: string, chunks: AsyncIterable<string>): Promise<number>;

  // Null when there is no such file.
  open(key: string): Promise<StoredFile | null>;

  // Does nothing when the file is already gone.
  remove(key: string): Promise<void>;
};

const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const isNotFound = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

type CreateLocalFileStorageOptions = {
  directory: string;
};

export const createLocalFileStorage = ({
  directory,
}: CreateLocalFileStorageOptions): FileStorage => {
  const root = path.resolve(directory);

  // Keys never come from users, but a key with a slash or ".." must not
  // reach outside the directory even by mistake.
  const pathFor = (key: string) => {
    if (!KEY_PATTERN.test(key)) {
      throw new Error(`Invalid file key: ${key}`);
    }

    return path.join(root, key);
  };

  const write = async (
    key: string,
    chunks: AsyncIterable<string>,
  ): Promise<number> => {
    const target = pathFor(key);
    // Hidden, unique name: a retry of the same job never writes into the
    // file of an attempt that is still running.
    const temporary = path.join(root, `.${key}.${randomUUID()}.part`);

    await mkdir(root, { recursive: true });

    try {
      // pipeline() waits whenever the disk is slower than the source, so
      // the source is only read as fast as the file is written.
      await pipeline(Readable.from(chunks), createWriteStream(temporary));

      const { size } = await stat(temporary);

      // Atomic on one file system: the file appears complete or not at all.
      await rename(temporary, target);

      return size;
    } catch (error) {
      await rm(temporary, { force: true });

      throw error;
    }
  };

  const openFile = async (key: string): Promise<StoredFile | null> => {
    try {
      const handle = await open(pathFor(key));
      const { size } = await handle.stat();

      // The stream closes the handle when it ends or is destroyed.
      return { stream: handle.createReadStream(), size };
    } catch (error) {
      if (isNotFound(error)) {
        return null;
      }

      throw error;
    }
  };

  const remove = async (key: string): Promise<void> => {
    await rm(pathFor(key), { force: true });
  };

  return { write, open: openFile, remove };
};
