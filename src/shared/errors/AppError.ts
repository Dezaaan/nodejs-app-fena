export type AppErrorOptions = {
  statusCode: number;
  code: string;
  message: string;
  // Sent to the client next to the message, e.g. which products are out of
  // stock, so it can point at them.
  details?: unknown;
};

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details: unknown;

  constructor({ statusCode, code, message, details }: AppErrorOptions) {
    super(message);

    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}
