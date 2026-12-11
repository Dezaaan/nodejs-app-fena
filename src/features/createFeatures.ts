import type { AppConfig } from "../config/config.js";
import type { Infrastructure } from "../infrastructure/createInfrastructure.js";
import { createSimulatedOutages } from "../shared/simulation/simulatedOutages.js";
import { createAuthFeature } from "./auth/auth.feature.js";
import { createEmailsFeature } from "./emails/emails.feature.js";
import { createMaintenanceFeature } from "./maintenance/maintenance.feature.js";
import { createOrdersFeature } from "./orders/orders.feature.js";
import { createPaymentsFeature } from "./payments/payments.feature.js";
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

  // Switches that take the simulated payment provider and email server
  // down (npm run outage).
  const outages = createSimulatedOutages({ redis: infrastructure.redis });

  const emails = createEmailsFeature({
    database: infrastructure.database,
    logger: infrastructure.logger,
    storage: infrastructure.storage,
    queueUrl: config.queue.url,
    config: config.emails,
    outages,
  });

  const payments = createPaymentsFeature({
    database: infrastructure.database,
    logger: infrastructure.logger,
    queueUrl: config.queue.url,
    config: config.payments,
    emailsProducer: emails.producer,
    outages,
  });

  const orders = createOrdersFeature({
    database: infrastructure.database,
    logger: infrastructure.logger,
    paymentsProducer: payments.producer,
    emailsProducer: emails.producer,
    config: config.orders,
  });

  const maintenance = createMaintenanceFeature({
    logger: infrastructure.logger,
    queueUrl: config.queue.url,
    ordersService: orders.service,
    paymentsRelay: payments.relay,
    emailsRelay: emails.relay,
    paymentsRedrive: payments.redrive,
    emailsRedrive: emails.redrive,
  });

  return {
    auth,
    products,
    orders,
    payments,
    emails,
    maintenance,
  };
};
