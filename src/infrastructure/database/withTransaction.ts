import type { PoolClient } from "pg";

import type { Database, Queryable } from "./database.types.js";

// Runs `work` in one transaction on one connection: commits when it
// resolves, rolls back when it throws. Queries meant to be part of the
// transaction must go through the `client` it receives.
export const withTransaction = async <T>(
  database: Database,
  work: (client: Queryable) => Promise<T>,
): Promise<T> => {
  const client: PoolClient = await database.connect();
  // A connection whose rollback failed is in an unknown state, so it is
  // closed instead of going back to the pool.
  let broken: Error | undefined;

  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");

    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      broken =
        rollbackError instanceof Error
          ? rollbackError
          : new Error("Rollback failed");
    }

    throw error;
  } finally {
    client.release(broken);
  }
};
