import { z } from "zod";
import type {
  Product,
  ProductsFilters,
  ProductsSort,
} from "./products.types.js";

// A cursor marks the last product of a page: the next page starts right
// after it. It also carries the sort and filters it was made for, so a client
// only sends the cursor back and can't mix it with a different query, which
// would silently skip or repeat products.
//
// Cursors are opaque to clients but not secret: they hold nothing beyond the
// caller's own query.
const cursorSchema = z
  .object({
    sortBy: z.enum(["name", "inStock"]),
    sortOrder: z.enum(["asc", "desc"]),
    search: z.string().optional(),
    name: z.string().optional(),
    description: z.string().optional(),
    category: z.enum(["furniture", "electronics", "none"]).optional(),
    availability: z.enum(["in_stock", "backorder", "sold_out"]).optional(),
    // The last product's sort value and its id, which breaks ties between
    // products with the same name or stock.
    value: z.union([z.string(), z.number().int()]),
    id: z.string().min(1).max(200),
  })
  .strict()
  .refine(
    (cursor) =>
      cursor.sortBy === "name"
        ? typeof cursor.value === "string"
        : typeof cursor.value === "number",
    "value does not match sortBy",
  );

export type ProductsCursor = ProductsSort &
  ProductsFilters & {
    value: string | number;
    id: string;
  };

// Only the filters that are set, so an unset one isn't carried as undefined.
// Accepts a parsed query or cursor, whose unset filters are undefined.
export const pickFilters = (filters: {
  [Key in keyof ProductsFilters]?: ProductsFilters[Key] | undefined;
}): ProductsFilters => ({
  ...(filters.search !== undefined && { search: filters.search }),
  ...(filters.name !== undefined && { name: filters.name }),
  ...(filters.description !== undefined && {
    description: filters.description,
  }),
  ...(filters.category !== undefined && { category: filters.category }),
  ...(filters.availability !== undefined && {
    availability: filters.availability,
  }),
});

export const encodeProductsCursor = (cursor: ProductsCursor): string =>
  Buffer.from(JSON.stringify(cursor)).toString("base64url");

// Returns null for anything that isn't a cursor this API created.
export const decodeProductsCursor = (text: string): ProductsCursor | null => {
  try {
    const json: unknown = JSON.parse(
      Buffer.from(text, "base64url").toString("utf8"),
    );
    const result = cursorSchema.safeParse(json);

    if (!result.success) {
      return null;
    }

    const { search, name, description, category, availability, ...rest } =
      result.data;

    return {
      ...rest,
      ...pickFilters({ search, name, description, category, availability }),
    };
  } catch {
    return null;
  }
};

const sortValueOf = (
  product: Product,
  sortBy: ProductsSort["sortBy"],
): string | number => (sortBy === "name" ? product.name : product.inStock);

export const cursorAfter = (
  product: Product,
  sort: ProductsSort,
  filters: ProductsFilters,
): string =>
  encodeProductsCursor({
    sortBy: sort.sortBy,
    sortOrder: sort.sortOrder,
    ...pickFilters(filters),
    value: sortValueOf(product, sort.sortBy),
    id: product.id,
  });
