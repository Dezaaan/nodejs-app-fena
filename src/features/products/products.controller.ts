import type { RequestHandler } from "express";

import { mapPaginatedResult } from "../../shared/mapping/mapPaginatedResult.js";
import { validatedHandler } from "../../shared/http/validatedHandler.js";
import {
  mapProductToResponseDto,
  mapProductsQueryToOptions,
} from "./products.mapper.js";
import { productsQuerySchema } from "./products.schema.js";
import type { ProductsService } from "./products.service.js";

export type ProductsController = {
  getProducts: RequestHandler;
};

type CreateProductsControllerDependencies = {
  productsService: ProductsService;
};

export const createProductsController = ({
  productsService,
}: CreateProductsControllerDependencies): ProductsController => {
  const getProducts = validatedHandler(
    { query: productsQuerySchema },
    async ({ query }, response) => {
      const result = await productsService.getProducts(
        mapProductsQueryToOptions(query),
      );

      response
        .status(200)
        .json(mapPaginatedResult(result, mapProductToResponseDto));
    },
  );

  return {
    getProducts,
  };
};
