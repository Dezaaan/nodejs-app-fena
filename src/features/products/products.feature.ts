import type { Database } from "../../infrastructure/database/database.types.js";
import type { ProductsController } from "./products.controller.js";
import { createProductsController } from "./products.controller.js";
import { createPostgresProductsRepository } from "./products.repository.postgres.js";
import type { ProductsService } from "./products.service.js";
import { createProductsService } from "./products.service.js";

export type ProductsFeature = {
  service: ProductsService;
  controller: ProductsController;
};

type CreateProductsFeatureDependencies = {
  database: Database;
};

export const createProductsFeature = ({
  database,
}: CreateProductsFeatureDependencies): ProductsFeature => {
  const repository = createPostgresProductsRepository({ database });

  const service = createProductsService({ productsRepository: repository });

  const controller = createProductsController({ productsService: service });

  return {
    service,
    controller,
  };
};
