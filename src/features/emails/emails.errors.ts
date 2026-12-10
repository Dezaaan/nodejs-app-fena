import { AppError } from "../../shared/errors/AppError.js";

// Not paid yet, or the email is still on its way (or delayed).
export const emailNotSent = () =>
  new AppError({
    statusCode: 404,
    code: "EMAIL_NOT_SENT",
    message: "This order's confirmation email hasn't been sent yet",
  });
