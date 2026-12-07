import type {
  Product,
  ProductsFilters,
  ProductsQueryOptions,
} from "./products.types.js";

export type ProductsRepository = {
  // `hasMore` says whether another page follows this one.
  findMany(options: ProductsQueryOptions): Promise<{
    items: Product[];
    hasMore: boolean;
  }>;

  // Counts matching products, but stops at `limit`, so a large catalogue
  // costs no more to count than `limit` products.
  countMany(filters: ProductsFilters, limit: number): Promise<number>;
};
