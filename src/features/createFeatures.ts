import type { AppConfig } from "../config/config.js";
import type { Infrastructure } from "../infrastructure/createInfrastructure.js";
import { createAuthFeature } from "./auth/auth.feature.js";
import { createProductsFeature } from "./products/products.feature.js";

export const createFeatures = (
  infrastructure: Infrastructure,
  config: AppConfig,
) => {
  const auth = createAuthFeature({
    database: infrastructure.database,
    logger: infrastructure.logger,
    config: config.auth,
  });

  const products = createProductsFeature({
    database: infrastructure.database,
  });

  return {
    auth,
    products,
  };
};
