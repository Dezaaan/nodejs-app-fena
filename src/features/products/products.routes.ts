import { Router } from "express";
import type { ProductsController } from "./products.controller.js";

type CreateProductsRoutesDependencies = {
  productsController: ProductsController;
};

// Public: customers browse the catalogue without logging in (customer
// authentication is outside this project's scope). Read-only, and covered by
// the API-wide rate limit.
export const createProductsRoutes = ({
  productsController,
}: CreateProductsRoutesDependencies): Router => {
  const router = Router();

  router.get("/", productsController.getProducts);

  return router;
};
