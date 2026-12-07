import { BadRequestError } from "../../shared/errors/BadRequestError.js";
import { decodeProductsCursor } from "./products.cursor.js";
import type { ProductResponseDto } from "./products.dto.js";
import type { ProductsQuery } from "./products.schema.js";
import type { Product, ProductsQueryOptions } from "./products.types.js";

export const mapProductToResponseDto = (
  product: Product,
): ProductResponseDto => ({
  id: product.id,
  name: product.name,
  shortDescription: product.shortDescription,
  inStock: product.inStock,
  allowSellingWhenOutOfStock: product.allowSellingWhenOutOfStock,
  category: product.category,
  priceList: {
    ...(product.priceGbpMinor !== null && { gbpMinor: product.priceGbpMinor }),
    ...(product.priceEurMinor !== null && { eurMinor: product.priceEurMinor }),
  },
});

const DEFAULT_SORT = { sortBy: "name", sortOrder: "asc" } as const;

const FILTER_KEYS = ["search", "name", "category"] as const;

export const mapProductsQueryToOptions = (
  query: ProductsQuery,
): ProductsQueryOptions => {
  if (query.cursor === undefined) {
    return {
      pageSize: query.pageSize,
      sortBy: query.sortBy ?? DEFAULT_SORT.sortBy,
      sortOrder: query.sortOrder ?? DEFAULT_SORT.sortOrder,
      ...(query.search !== undefined && { search: query.search }),
      ...(query.name !== undefined && { name: query.name }),
      ...(query.category !== undefined && { category: query.category }),
      position: { kind: "page", page: query.page ?? 1 },
    };
  }

  const cursor = decodeProductsCursor(query.cursor);

  if (!cursor) {
    throw new BadRequestError("INVALID_CURSOR", "The cursor is not valid");
  }

  // The cursor carries the sort and filters. Repeating them is allowed (a
  // client may resend its whole query), but changing them is not.
  const conflicts = (["sortBy", "sortOrder", ...FILTER_KEYS] as const).some(
    (key) => query[key] !== undefined && query[key] !== cursor[key],
  );

  if (conflicts) {
    throw new BadRequestError(
      "CURSOR_MISMATCH",
      "The cursor belongs to a different sort or filter; start again without it",
    );
  }

  return {
    pageSize: query.pageSize,
    sortBy: cursor.sortBy,
    sortOrder: cursor.sortOrder,
    ...(cursor.search !== undefined && { search: cursor.search }),
    ...(cursor.name !== undefined && { name: cursor.name }),
    ...(cursor.category !== undefined && { category: cursor.category }),
    position: { kind: "after", value: cursor.value, id: cursor.id },
  };
};
