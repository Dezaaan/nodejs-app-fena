import { Router } from "express";

import type { OrdersController } from "./orders.controller.js";

type Dependencies = {
  ordersController: OrdersController;
};

// Public, like the catalogue: the assessment has no login, so customers
// order without one and are identified by their email, and the list of
// every customer's orders is open too. An order's id is a random UUID, so
// only whoever placed it, or finds it in the list, can look it up. Covered
// by the API-wide rate limit.
export const createOrdersRoutes = ({
  ordersController,
}: Dependencies): Router => {
  const router = Router();

  router.get("/", ordersController.listOrders);
  router.post("/customer", ordersController.findCustomer);
  router.post("/quote", ordersController.quote);
  router.post("/", ordersController.place);
  router.get("/:orderId", ordersController.getOrder);
  router.post("/:orderId/payments", ordersController.retryPayment);
  router.post("/:orderId/refunds", ordersController.requestRefund);

  return router;
};
