import { Router } from "express";

import type { EmailsController } from "./emails.controller.js";

type Dependencies = {
  emailsController: EmailsController;
};

// Mounted at /orders/:orderId/confirmation-email. Public like the order
// itself: whoever has the order's id may read it.
export const createEmailsRoutes = ({
  emailsController,
}: Dependencies): Router => {
  // Sees the :orderId of the path it is mounted at.
  const router = Router({ mergeParams: true });

  router.get("/", emailsController.getConfirmationEmail);

  return router;
};
