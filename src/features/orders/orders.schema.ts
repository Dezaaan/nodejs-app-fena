import { z } from "zod";

import { ORDER_STATUSES, PAYMENT_STATUSES } from "./orders.types.js";

// The most of one product an order may hold. An assumption, not a business
// rule: it stops mistakes like an extra zero from placing an order.
export const MAX_QUANTITY_PER_PRODUCT = 99;

export const MAX_ITEMS_PER_ORDER = 100;

const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));

// POST, not GET with the email in the URL, so emails stay out of access logs.
export const customerLookupSchema = z.strictObject({
  email: emailSchema,
});

export const orderInputSchema = z.strictObject({
  email: emailSchema,
  items: z
    .array(
      z.strictObject({
        productId: z.string().trim().min(1).max(100),
        quantity: z.number().int().min(1).max(MAX_QUANTITY_PER_PRODUCT),
      }),
    )
    .min(1)
    .max(MAX_ITEMS_PER_ORDER)
    .refine(
      (items) =>
        new Set(items.map((item) => item.productId)).size === items.length,
      "Each product may appear only once; use its quantity instead",
    ),
  // An empty code means none, so a cleared form field needs no special case.
  couponCode: z
    .string()
    .trim()
    .max(50)
    .optional()
    .transform((code) => code || undefined),
});

// Optional: without it, a retried request may place a second order.
export const idempotencyKeySchema = z.uuid().optional();

export const orderParamsSchema = z.strictObject({
  orderId: z.uuid(),
});

export type OrderInputBody = z.infer<typeof orderInputSchema>;

// GET /orders: newest first. `customer` matches part of the email.
export const ordersQuerySchema = z.object({
  page: z.coerce.number().int().positive().max(10_000).default(1),
  pageSize: z.coerce.number().int().positive().max(100).default(20),
  customer: z.string().trim().toLowerCase().min(1).max(254).optional(),
  status: z.enum(ORDER_STATUSES).optional(),
  paymentStatus: z.enum(PAYMENT_STATUSES).optional(),
});
