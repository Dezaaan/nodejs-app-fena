import type { RequestHandler } from "express";

import { validatedHandler } from "../../shared/http/validatedHandler.js";
import {
  mapCustomerToDto,
  mapOrdersPageToDto,
  mapOrderToDto,
  mapPricedOrderToDto,
} from "./orders.dto.js";
import {
  customerLookupSchema,
  idempotencyKeySchema,
  orderInputSchema,
  orderParamsSchema,
  ordersQuerySchema,
} from "./orders.schema.js";
import type { OrdersService } from "./orders.service.js";

export type OrdersController = {
  findCustomer: RequestHandler;
  quote: RequestHandler;
  place: RequestHandler;
  getOrder: RequestHandler;
  retryPayment: RequestHandler;
  listOrders: RequestHandler;
};

type Dependencies = {
  ordersService: OrdersService;
};

export const createOrdersController = ({
  ordersService,
}: Dependencies): OrdersController => {
  const findCustomer = validatedHandler(
    { body: customerLookupSchema },
    async ({ body }, response) => {
      const found = await ordersService.findCustomer(body.email);

      response.status(200).json(mapCustomerToDto(found));
    },
  );

  const quote = validatedHandler(
    { body: orderInputSchema },
    async ({ body }, response) => {
      const priced = await ordersService.quote(body);

      response.status(200).json(mapPricedOrderToDto(priced));
    },
  );

  const place = validatedHandler(
    { body: orderInputSchema },
    async ({ body }, response, request) => {
      const idempotencyKey = idempotencyKeySchema.parse(
        request.get("idempotency-key"),
      );
      const { order, created } = await ordersService.place(
        body,
        idempotencyKey,
      );

      // A repeated attempt gets the order it placed the first time.
      if (!created) {
        response.setHeader("Idempotent-Replayed", "true");
      }

      response
        .status(created ? 201 : 200)
        .location(`/api/v1/orders/${order.id}`)
        .json(mapOrderToDto(order));
    },
  );

  const getOrder = validatedHandler(
    { params: orderParamsSchema },
    async ({ params }, response) => {
      const order = await ordersService.getOrder(params.orderId);

      response.status(200).json(mapOrderToDto(order));
    },
  );

  // 202: the charge is under way. The order's page follows it.
  const retryPayment = validatedHandler(
    { params: orderParamsSchema },
    async ({ params }, response) => {
      const order = await ordersService.retryPayment(params.orderId);

      response
        .status(202)
        .location(`/api/v1/orders/${order.id}`)
        .json(mapOrderToDto(order));
    },
  );

  const listOrders = validatedHandler(
    { query: ordersQuerySchema },
    async ({ query }, response) => {
      const page = await ordersService.listOrders(query);

      response.status(200).json(mapOrdersPageToDto(page, query));
    },
  );

  return { findCustomer, quote, place, getOrder, retryPayment, listOrders };
};
