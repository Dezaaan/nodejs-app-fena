// Initial customers and products, in the shape the existing customer and
// product management system uses. The seed script maps them to tables.
//
// The data covers the cases the Orders module must handle: customers whose
// currency differs from their delivery country's, expired coupons, coupons
// limited to one category, two customers holding the same code, products with
// no category, products priced in only one currency, sold-out products, and
// products that may be sold while out of stock.

export type Category = "furniture" | "electronics" | null;

export type DiscountCoupon = {
  code: string;
  expired: boolean;
  discountPercentage: number;
  category: Category;
};

export type Customer = {
  id: string;
  name: string;
  email: string;
  deliveryCountry: "GB" | "IE";
  orderCurrency: "GBP" | "EUR";
  completedOrdersCount: number;
  abandonedOrdersCount: number;
  discountCoupons: DiscountCoupon[];
};

export type PriceList = {
  gbpMinor?: number;
  eurMinor?: number;
};

export type Product = {
  id: string;
  name: string;
  shortDescription: string;
  inStock: number;
  allowSellingWhenOutOfStock: boolean;
  category: Category;
  priceList: PriceList;
};

export const customers: Customer[] = [
  {
    id: "cust_001",
    name: "Oliver Bennett",
    email: "oliver.bennett@example.com",
    deliveryCountry: "GB",
    orderCurrency: "GBP",
    completedOrdersCount: 5,
    abandonedOrdersCount: 1,
    discountCoupons: [
      {
        code: "WELCOME10",
        expired: false,
        discountPercentage: 10,
        category: null,
      },
      {
        code: "FURNITURE15",
        expired: false,
        discountPercentage: 15,
        category: "furniture",
      },
      {
        code: "SUMMER20",
        expired: true,
        discountPercentage: 20,
        category: null,
      },
    ],
  },
  {
    id: "cust_002",
    name: "Aoife Murphy",
    email: "aoife.murphy@example.com",
    deliveryCountry: "IE",
    orderCurrency: "EUR",
    completedOrdersCount: 2,
    abandonedOrdersCount: 0,
    discountCoupons: [
      // Same code as Oliver's: codes are unique per customer.
      {
        code: "WELCOME10",
        expired: false,
        discountPercentage: 10,
        category: null,
      },
      {
        code: "TECH25",
        expired: false,
        discountPercentage: 25,
        category: "electronics",
      },
    ],
  },
  {
    id: "cust_003",
    name: "Amelia Clarke",
    email: "amelia.clarke@example.com",
    deliveryCountry: "GB",
    orderCurrency: "GBP",
    completedOrdersCount: 0,
    abandonedOrdersCount: 3,
    discountCoupons: [],
  },
  {
    // Delivers to Ireland (Irish VAT) but pays in pounds.
    id: "cust_004",
    name: "Sean O'Brien",
    email: "sean.obrien@example.com",
    deliveryCountry: "IE",
    orderCurrency: "GBP",
    completedOrdersCount: 12,
    abandonedOrdersCount: 2,
    discountCoupons: [
      {
        code: "LOYAL5",
        expired: false,
        discountPercentage: 5,
        category: null,
      },
      {
        code: "ELECTRONICS10",
        expired: true,
        discountPercentage: 10,
        category: "electronics",
      },
    ],
  },
  {
    id: "cust_005",
    name: "Niamh Kelly",
    email: "niamh.kelly@example.com",
    deliveryCountry: "IE",
    orderCurrency: "EUR",
    completedOrdersCount: 0,
    abandonedOrdersCount: 0,
    discountCoupons: [
      {
        code: "FURNITURE30",
        expired: false,
        discountPercentage: 30,
        category: "furniture",
      },
    ],
  },
];

export const products: Product[] = [
  {
    id: "prod_001",
    name: "Oak Dining Table",
    shortDescription: "Solid oak table that seats six.",
    inStock: 4,
    allowSellingWhenOutOfStock: false,
    category: "furniture",
    priceList: { gbpMinor: 49900, eurMinor: 57900 },
  },
  {
    id: "prod_002",
    name: "Ergonomic Office Chair",
    shortDescription: "Adjustable chair with lumbar support.",
    inStock: 12,
    allowSellingWhenOutOfStock: false,
    category: "furniture",
    priceList: { gbpMinor: 18900, eurMinor: 21900 },
  },
  {
    // Made to order: can be sold with no stock.
    id: "prod_003",
    name: "Three-Seater Sofa",
    shortDescription: "Fabric sofa, made to order.",
    inStock: 0,
    allowSellingWhenOutOfStock: true,
    category: "furniture",
    priceList: { gbpMinor: 89900, eurMinor: 104900 },
  },
  {
    // Sold out and can't be ordered.
    id: "prod_004",
    name: "Walnut Bookshelf",
    shortDescription: "Five-shelf bookcase in walnut veneer.",
    inStock: 0,
    allowSellingWhenOutOfStock: false,
    category: "furniture",
    priceList: { gbpMinor: 12900, eurMinor: 14900 },
  },
  {
    id: "prod_005",
    name: "Wireless Headphones",
    shortDescription: "Over-ear headphones with noise cancelling.",
    inStock: 25,
    allowSellingWhenOutOfStock: false,
    category: "electronics",
    priceList: { gbpMinor: 12999, eurMinor: 14999 },
  },
  {
    // Low stock: only 2 can be ordered.
    id: "prod_006",
    name: "27-inch 4K Monitor",
    shortDescription: "IPS monitor with USB-C.",
    inStock: 2,
    allowSellingWhenOutOfStock: false,
    category: "electronics",
    priceList: { gbpMinor: 32900, eurMinor: 37900 },
  },
  {
    // Already oversold: 3 units ordered that are not in stock.
    id: "prod_007",
    name: "Mechanical Keyboard",
    shortDescription: "Tenkeyless keyboard with hot-swap switches.",
    inStock: -3,
    allowSellingWhenOutOfStock: true,
    category: "electronics",
    priceList: { gbpMinor: 8999, eurMinor: 10499 },
  },
  {
    // No category: only coupons without a category discount it.
    id: "prod_008",
    name: "Desk Lamp",
    shortDescription: "LED lamp with adjustable arm.",
    inStock: 30,
    allowSellingWhenOutOfStock: false,
    category: null,
    priceList: { gbpMinor: 2999, eurMinor: 3499 },
  },
  {
    // Sold in pounds only.
    id: "prod_009",
    name: "Wall Clock",
    shortDescription: "Silent quartz clock, 30 cm.",
    inStock: 15,
    allowSellingWhenOutOfStock: false,
    category: null,
    priceList: { gbpMinor: 1999 },
  },
  {
    // Sold in euros only.
    id: "prod_010",
    name: "Bluetooth Speaker",
    shortDescription: "Portable waterproof speaker.",
    inStock: 8,
    allowSellingWhenOutOfStock: false,
    category: "electronics",
    priceList: { eurMinor: 6999 },
  },
];
