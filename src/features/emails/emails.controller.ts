import type { RequestHandler } from "express";

import { validatedHandler } from "../../shared/http/validatedHandler.js";
import { orderParamsSchema } from "../orders/orders.schema.js";
import { mapSentEmailToDto } from "./emails.dto.js";
import type { EmailType } from "./emails.types.js";
import type { SentEmailsService } from "./sentEmails.service.js";

export type EmailsController = {
  getConfirmationEmail: RequestHandler;
  getRefundEmail: RequestHandler;
};

type Dependencies = {
  sentEmailsService: SentEmailsService;
};

export const createEmailsController = ({
  sentEmailsService,
}: Dependencies): EmailsController => {
  const getEmail = (type: EmailType) =>
    validatedHandler(
      { params: orderParamsSchema },
      async ({ params }, response) => {
        const email = await sentEmailsService.getEmail(params.orderId, type);

        response.status(200).json(mapSentEmailToDto(email));
      },
    );

  return {
    getConfirmationEmail: getEmail("order_confirmation"),
    getRefundEmail: getEmail("refund_confirmation"),
  };
};
