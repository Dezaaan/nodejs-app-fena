import type { RequestHandler } from "express";

import { validatedHandler } from "../../shared/http/validatedHandler.js";
import { orderParamsSchema } from "../orders/orders.schema.js";
import { mapSentEmailToDto } from "./emails.dto.js";
import type { SentEmailsService } from "./sentEmails.service.js";

export type EmailsController = {
  getConfirmationEmail: RequestHandler;
};

type Dependencies = {
  sentEmailsService: SentEmailsService;
};

export const createEmailsController = ({
  sentEmailsService,
}: Dependencies): EmailsController => ({
  getConfirmationEmail: validatedHandler(
    { params: orderParamsSchema },
    async ({ params }, response) => {
      const email = await sentEmailsService.getConfirmation(params.orderId);

      response.status(200).json(mapSentEmailToDto(email));
    },
  ),
});
