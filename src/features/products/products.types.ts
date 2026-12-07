export type ProductCategory = "furniture" | "electronics";

export type Product = {
  id: string;
  name: string;
  shortDescription: string;
  // Below 0 only when allowSellingWhenOutOfStock: units ordered but not in
  // stock.
  inStock: number;
  allowSellingWhenOutOfStock: boolean;
  category: ProductCategory | null;
  // Minor units (pence, cents), excluding VAT. Null: not sold in that
  // currency.
  priceGbpMinor: number | null;
  priceEurMinor: number | null;
  createdAt: Date;
  updatedAt: Date;
};

export type ProductsSortField = "name" | "inStock";

export type SortOrder = "asc" | "desc";

export type ProductsSort = {
  sortBy: ProductsSortField;
  sortOrder: SortOrder;
};

export type ProductsFilters = {
  // Matches name or short description.
  search?: string;
  name?: string;
  // "none": products without a category.
  category?: ProductCategory | "none";
};

// Where a page starts: a page number, or right after a given product
// (cursor). The value is the last product's name or stock.
export type ProductsPosition =
  | { kind: "page"; page: number }
  | { kind: "after"; value: string | number; id: string };

export type ProductsQueryOptions = ProductsSort &
  ProductsFilters & {
    pageSize: number;
    position: ProductsPosition;
  };
