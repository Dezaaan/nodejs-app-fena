import { Router } from "express";

import type { OrdersController } from "./orders.controller.js";

type Dependencies = {
  ordersController: OrdersController;
};

// Public, like the catalogue: customers order without logging in and are
// identified by their email (customer authentication is outside this
// project's scope). An order's id is a random UUID, so only whoever placed
// it can look it up. Covered by the API-wide rate limit.
export const createOrdersRoutes = ({
  ordersController,
}: Dependencies): Router => {
  const router = Router();

  router.post("/customer", ordersController.findCustomer);
  router.post("/quote", ordersController.quote);
  router.post("/", ordersController.place);
  router.get("/:orderId", ordersController.getOrder);

  return router;
};
