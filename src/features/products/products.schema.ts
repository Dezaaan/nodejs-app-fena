import { z } from "zod";

// Two ways to page: `page` (default 1), or `cursor` from a previous
// response's `nextCursor`. Sort defaults to name asc; with a cursor, the sort
// and filters come from the cursor.
export const productsQuerySchema = z
  .object({
    page: z.coerce.number().int().positive().optional(),
    cursor: z.string().min(1).max(2_000).optional(),
    pageSize: z.coerce.number().int().positive().max(100).default(20),
    search: z.string().trim().min(1).max(200).optional(),
    name: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().min(1).max(200).optional(),
    category: z.enum(["furniture", "electronics", "none"]).optional(),
    availability: z.enum(["in_stock", "backorder", "sold_out"]).optional(),
    sortBy: z.enum(["name", "inStock"]).optional(),
    sortOrder: z.enum(["asc", "desc"]).optional(),
  })
  .refine((query) => query.page === undefined || query.cursor === undefined, {
    message: "Use either page or cursor, not both",
    path: ["cursor"],
  });

export type ProductsQuery = z.infer<typeof productsQuerySchema>;
