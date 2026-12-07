import type { Product } from "./products.types.js";

// The shape the existing product management system uses: a price is left
// out of priceList when the product isn't sold in that currency.
export type ProductResponseDto = Pick<
  Product,
  | "id"
  | "name"
  | "shortDescription"
  | "inStock"
  | "allowSellingWhenOutOfStock"
  | "category"
> & {
  priceList: {
    gbpMinor?: number;
    eurMinor?: number;
  };
};
