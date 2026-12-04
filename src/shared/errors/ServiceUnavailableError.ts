import { AppError } from "./AppError.js";

export class ServiceUnavailableError extends AppError {
  constructor(message = "The service is busy, try again shortly") {
    super({
      statusCode: 503,
      code: "SERVICE_UNAVAILABLE",
      message,
    });

    this.name = "ServiceUnavailableError";
  }
}
