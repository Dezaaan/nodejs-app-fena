import type { PaginatedResult } from "../../shared/pagination/pagination.types.js";
import { cursorAfter } from "./products.cursor.js";
import type { ProductsRepository } from "./products.repository.js";
import type {
  Product,
  ProductsFilters,
  ProductsQueryOptions,
} from "./products.types.js";

// Page-number responses count matching products up to this many; beyond it
// the client shows "1,000+". Counting costs as much as reading every match.
export const MAX_COUNTED_PRODUCTS = 1_000;

// Text searches aren't counted: matching text costs PostgreSQL more to plan
// than to run, so a count next to the page query would double the cost of
// every search. The category filter is an exact match and is still counted.
const isTextFiltered = (filters: ProductsFilters) =>
  filters.search !== undefined || filters.name !== undefined;

export type ProductsService = {
  getProducts(options: ProductsQueryOptions): Promise<PaginatedResult<Product>>;
};

type CreateProductsServiceDependencies = {
  productsRepository: ProductsRepository;
};

export const createProductsService = ({
  productsRepository,
}: CreateProductsServiceDependencies): ProductsService => {
  const getProducts = async (
    options: ProductsQueryOptions,
  ): Promise<PaginatedResult<Product>> => {
    const { position, pageSize } = options;
    const filters: ProductsFilters = {
      ...(options.search !== undefined && { search: options.search }),
      ...(options.name !== undefined && { name: options.name }),
      ...(options.category !== undefined && { category: options.category }),
    };

    const nextCursorFor = (items: Product[], hasMore: boolean) => {
      const last = items.at(-1);

      return hasMore && last ? cursorAfter(last, options, filters) : null;
    };

    if (position.kind === "after") {
      // Cursor pages have no total: skipping the count is what keeps every
      // page as cheap as the first.
      const { items, hasMore } = await productsRepository.findMany(options);

      return {
        items,
        pagination: { pageSize, nextCursor: nextCursorFor(items, hasMore) },
      };
    }

    if (isTextFiltered(filters)) {
      const { items, hasMore } = await productsRepository.findMany(options);

      return {
        items,
        pagination: {
          page: position.page,
          pageSize,
          nextCursor: nextCursorFor(items, hasMore),
        },
      };
    }

    // One more than the limit shows whether the total was cut off.
    const [{ items, hasMore }, counted] = await Promise.all([
      productsRepository.findMany(options),
      productsRepository.countMany(filters, MAX_COUNTED_PRODUCTS + 1),
    ]);

    const totalItemsCapped = counted > MAX_COUNTED_PRODUCTS;
    const totalItems = Math.min(counted, MAX_COUNTED_PRODUCTS);

    return {
      items,
      pagination: {
        page: position.page,
        pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / pageSize),
        totalItemsCapped,
        nextCursor: nextCursorFor(items, hasMore),
      },
    };
  };

  return {
    getProducts,
  };
};
