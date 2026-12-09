import type { ErrorRequestHandler } from "express";
import { z, ZodError } from "zod";
import type { Logger } from "../../infrastructure/createLogger.js";
import { isDatabaseBusyError } from "../../infrastructure/database/isDatabaseBusyError.js";
import { AppError } from "./AppError.js";

// Errors raised by express.json() (malformed JSON, body too large, ...)
const getBodyParserErrorStatus = (error: unknown): number | undefined => {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }

  const { status, expose } = error as { status?: unknown; expose?: unknown };

  return typeof status === "number" && expose === true ? status : undefined;
};

export const createErrorMiddleware = (logger: Logger): ErrorRequestHandler => {
  // Express only recognizes error handlers that declare all 4 parameters.
  return (error, request, response, next) => {
    if (response.headersSent) {
      next(error);

      return;
    }

    if (error instanceof AppError) {
      response.status(error.statusCode).json({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details !== undefined && { details: error.details }),
        },
      });

      return;
    }

    if (error instanceof ZodError) {
      response.status(400).json({
        error: {
          code: "VALIDATION_ERROR",
          details: z.flattenError(error),
          message: "Invalid request data",
        },
      });

      return;
    }

    const bodyParserErrorStatus = getBodyParserErrorStatus(error);

    if (bodyParserErrorStatus !== undefined) {
      const isTooLarge = bodyParserErrorStatus === 413;

      response.status(bodyParserErrorStatus).json({
        error: {
          code: isTooLarge ? "PAYLOAD_TOO_LARGE" : "BAD_REQUEST",
          message: isTooLarge
            ? "Request body is too large"
            : "Request could not be processed",
        },
      });

      return;
    }

    if (isDatabaseBusyError(error)) {
      logger.warn("Database too busy to answer in time", {
        error,
        method: request.method,
        path: request.originalUrl,
      });

      response.setHeader("Retry-After", "1");
      response.status(503).json({
        error: {
          code: "SERVICE_UNAVAILABLE",
          message: "The service is busy, try again shortly",
        },
      });

      return;
    }

    logger.error("Unhandled application error", {
      error,
      method: request.method,
      path: request.originalUrl,
      requestId: response.locals.requestId,
    });

    response.status(500).json({
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "An unexpected error occurred",
      },
    });
  };
};
