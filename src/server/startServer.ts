import type { Express } from "express";
import type { AppContainer } from "../app/container.types.js";

const SHUTDOWN_TIMEOUT_MS = 10_000;

type StartServerDependencies = {
  app: Express;
  container: AppContainer;
};

export const startServer = ({ app, container }: StartServerDependencies) => {
  const {
    config,
    infrastructure: { database, redis, logger },
    features,
  } = container;

  const tokenCleanup = features.auth.startTokenCleanup();

  // Express 5 also calls this callback when listening fails.
  const server = app.listen(config.app.port, (error) => {
    if (error) {
      logger.error("Failed to start HTTP server", {
        error,
        port: config.app.port,
      });

      process.exit(1);
    }

    logger.info("Application started", {
      port: config.app.port,
      environment: config.app.environment,
    });
  });

  let isShuttingDown = false;

  const closeConnectionsAndExit = async (): Promise<void> => {
    try {
      // Let a cleanup in progress finish before its connection goes away.
      await tokenCleanup.stop();

      await Promise.all([
        database.close(),
        redis.close(),
        features.payments.close(),
        features.emails.close(),
      ]);

      logger.info("Database, Redis and queue connections closed");

      logger.info("Application stopped successfully");

      process.exit(0);
    } catch (error) {
      logger.error("Failed during application shutdown", {
        error,
      });

      process.exit(1);
    }
  };

  const shutdown = (signal: NodeJS.Signals): void => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;

    logger.info("Shutdown started", {
      signal,
    });

    // unref() so this timer alone never keeps the process alive.
    setTimeout(() => {
      logger.error("Shutdown timed out, forcing exit", {
        timeoutMs: SHUTDOWN_TIMEOUT_MS,
      });

      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS).unref();

    server.close((serverError) => {
      if (serverError) {
        logger.error("Failed to close HTTP server", {
          error: serverError,
        });

        process.exit(1);
      }

      void closeConnectionsAndExit();
    });
  };

  process.on("SIGINT", () => {
    shutdown("SIGINT");
  });

  process.on("SIGTERM", () => {
    shutdown("SIGTERM");
  });

  return server;
};
