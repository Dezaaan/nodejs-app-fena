import { Router, type RequestHandler } from "express";

import { requirePermission } from "../../shared/http/requirePermission.js";
import type { OrdersController } from "./orders.controller.js";

type Dependencies = {
  ordersController: OrdersController;
  requireAuth: RequestHandler;
};

// Public, like the catalogue: customers order without logging in and are
// identified by their email (customer authentication is outside this
// project's scope). An order's id is a random UUID, so only whoever placed
// it can look it up. Covered by the API-wide rate limit.
//
// The list of every customer's orders is for logged-in users with
// orders.view.
export const createOrdersRoutes = ({
  ordersController,
  requireAuth,
}: Dependencies): Router => {
  const router = Router();

  router.get(
    "/",
    requireAuth,
    requirePermission("orders.view"),
    ordersController.listOrders,
  );

  router.post("/customer", ordersController.findCustomer);
  router.post("/quote", ordersController.quote);
  router.post("/", ordersController.place);
  router.get("/:orderId", ordersController.getOrder);

  return router;
};
