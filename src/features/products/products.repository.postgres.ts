import type { Database } from "../../infrastructure/database/database.types.js";
import type { ProductsRepository } from "./products.repository.js";
import type {
  Product,
  ProductAvailability,
  ProductCategory,
  ProductsFilters,
  ProductsQueryOptions,
} from "./products.types.js";

type ProductRow = {
  id: string;
  name: string;
  short_description: string;
  in_stock: number;
  allow_selling_when_out_of_stock: boolean;
  category: ProductCategory | null;
  price_gbp_minor: number | null;
  price_eur_minor: number | null;
  created_at: Date;
  updated_at: Date;
};

const mapProductRowToDomain = (row: ProductRow): Product => ({
  id: row.id,
  name: row.name,
  shortDescription: row.short_description,
  inStock: row.in_stock,
  allowSellingWhenOutOfStock: row.allow_selling_when_out_of_stock,
  category: row.category,
  priceGbpMinor: row.price_gbp_minor,
  priceEurMinor: row.price_eur_minor,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const PRODUCT_COLUMNS = `
  id, name, short_description, in_stock, allow_selling_when_out_of_stock,
  category, price_gbp_minor, price_eur_minor, created_at, updated_at
`;

const sortColumnMap = {
  name: "name",
  inStock: "in_stock",
} as const;

// Escapes LIKE metacharacters so user input only matches literally.
const toContainsPattern = (value: string): string =>
  `%${value.replace(/[\\%_]/g, "\\$&")}%`;

// The three states the table shows: stock left, still sold without stock
// (backorder), or not sold until restocked.
const AVAILABILITY_CONDITIONS: Record<ProductAvailability, string> = {
  in_stock: "in_stock > 0",
  backorder: "in_stock <= 0 AND allow_selling_when_out_of_stock",
  sold_out: "in_stock <= 0 AND NOT allow_selling_when_out_of_stock",
};

// Builds the WHERE conditions shared by the page and count queries.
const buildFilters = (filters: ProductsFilters) => {
  const params: unknown[] = [];
  const conditions: string[] = [];

  if (filters.search) {
    params.push(toContainsPattern(filters.search));

    conditions.push(
      `(name ILIKE $${params.length} OR short_description ILIKE $${params.length})`,
    );
  }

  if (filters.name) {
    params.push(toContainsPattern(filters.name));

    conditions.push(`name ILIKE $${params.length}`);
  }

  if (filters.description) {
    params.push(toContainsPattern(filters.description));

    conditions.push(`short_description ILIKE $${params.length}`);
  }

  if (filters.category === "none") {
    conditions.push("category IS NULL");
  } else if (filters.category) {
    params.push(filters.category);

    conditions.push(`category = $${params.length}`);
  }

  if (filters.availability) {
    conditions.push(AVAILABILITY_CONDITIONS[filters.availability]);
  }

  return { params, conditions };
};

const whereClause = (conditions: string[]) =>
  conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

type CreatePostgresProductsRepositoryDependencies = {
  database: Database;
};

export const createPostgresProductsRepository = ({
  database,
}: CreatePostgresProductsRepositoryDependencies): ProductsRepository => {
  const findMany = async (options: ProductsQueryOptions) => {
    const { params, conditions } = buildFilters(options);

    const sortColumn = sortColumnMap[options.sortBy];
    const descending = options.sortOrder === "desc";
    const sortOrder = descending ? "DESC" : "ASC";
    const { position } = options;

    if (position.kind === "after") {
      // Keyset pagination: start right after the cursor's product. The id
      // breaks ties, so products with the same name or stock are neither
      // skipped nor repeated.
      params.push(position.value, position.id);

      const valueParam =
        options.sortBy === "name"
          ? `$${params.length - 1}::text`
          : `$${params.length - 1}::integer`;

      conditions.push(
        `(${sortColumn}, id) ${descending ? "<" : ">"} (${valueParam}, $${params.length}::text)`,
      );
    }

    // One extra row tells whether another page follows.
    params.push(options.pageSize + 1);
    const limitParam = `$${params.length}`;

    let offsetClause = "";

    if (position.kind === "page") {
      // OFFSET still reads and skips every earlier row: fine for the first
      // pages, slow deep into a large list. Cursors avoid that.
      params.push((position.page - 1) * options.pageSize);
      offsetClause = `OFFSET $${params.length}`;
    }

    const result = await database.query<ProductRow>(
      `
        SELECT ${PRODUCT_COLUMNS}
        FROM products
        ${whereClause(conditions)}
        ORDER BY ${sortColumn} ${sortOrder}, id ${sortOrder}
        LIMIT ${limitParam}
        ${offsetClause}
      `,
      params,
    );

    const hasMore = result.rows.length > options.pageSize;
    const rows = hasMore ? result.rows.slice(0, options.pageSize) : result.rows;

    return {
      items: rows.map(mapProductRowToDomain),
      hasMore,
    };
  };

  const countMany = async (
    filters: ProductsFilters,
    limit: number,
  ): Promise<number> => {
    const { params, conditions } = buildFilters(filters);

    params.push(limit);

    const result = await database.query<{ count: number }>(
      `
        SELECT count(*)::int AS count
        FROM (
          SELECT 1
          FROM products
          ${whereClause(conditions)}
          LIMIT $${params.length}
        ) AS limited
      `,
      params,
    );

    return result.rows[0]?.count ?? 0;
  };

  return {
    countMany,
    findMany,
  };
};
