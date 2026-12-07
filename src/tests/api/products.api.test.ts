import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../app.js";
import { createTestContainer } from "../helpers/createTestContainer.js";
import { resetDatabase } from "../helpers/resetDatabase.js";

const container = createTestContainer();
const app = createApp(container);
const { database } = container.infrastructure;

type TestProduct = {
  id: string;
  name: string;
  shortDescription?: string;
  inStock?: number;
  allowSellingWhenOutOfStock?: boolean;
  category?: "furniture" | "electronics" | null;
  priceGbpMinor?: number | null;
  priceEurMinor?: number | null;
};

const insertProducts = async (products: TestProduct[]) => {
  for (const product of products) {
    await database.query(
      `
        INSERT INTO products (
          id, name, short_description, in_stock,
          allow_selling_when_out_of_stock, category,
          price_gbp_minor, price_eur_minor
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      `,
      [
        product.id,
        product.name,
        product.shortDescription ?? `About ${product.name}`,
        product.inStock ?? 10,
        product.allowSellingWhenOutOfStock ?? false,
        product.category ?? null,
        product.priceGbpMinor === undefined ? 1000 : product.priceGbpMinor,
        product.priceEurMinor === undefined ? 1200 : product.priceEurMinor,
      ],
    );
  }
};

const get = (url: string) => request(app).get(url);

const idsOf = (body: { items: { id: string }[] }) =>
  body.items.map((product) => product.id);

// Follows nextCursor from the first page to the end and returns every id.
const collectAllPages = async (firstUrl: string) => {
  const first = await get(firstUrl);
  const ids = idsOf(first.body);
  let cursor: string | null = first.body.pagination.nextCursor;

  while (cursor) {
    const page = await get(
      `/api/v1/products?pageSize=2&cursor=${encodeURIComponent(cursor)}`,
    );

    expect(page.status).toBe(200);

    ids.push(...idsOf(page.body));
    cursor = page.body.pagination.nextCursor;
  }

  return ids;
};

describe("Products API", () => {
  beforeEach(async () => {
    await resetDatabase(database);
  });

  beforeAll(async () => {
    await container.infrastructure.redis.connect();
  });

  afterAll(async () => {
    await database.close();
    await container.infrastructure.redis.close();
  });

  it("lists products without logging in, in the existing system's shape", async () => {
    await insertProducts([
      {
        id: "p1",
        name: "Wall Clock",
        shortDescription: "Silent clock",
        inStock: -3,
        allowSellingWhenOutOfStock: true,
        category: null,
        priceGbpMinor: 1999,
        priceEurMinor: null,
      },
    ]);

    const response = await get("/api/v1/products");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      items: [
        {
          id: "p1",
          name: "Wall Clock",
          shortDescription: "Silent clock",
          inStock: -3,
          allowSellingWhenOutOfStock: true,
          category: null,
          // A currency the product isn't sold in is left out.
          priceList: { gbpMinor: 1999 },
        },
      ],
      pagination: {
        page: 1,
        pageSize: 20,
        totalItems: 1,
        totalPages: 1,
        totalItemsCapped: false,
        nextCursor: null,
      },
    });
  });

  it("sorts by name by default", async () => {
    await insertProducts([
      { id: "p1", name: "Sofa" },
      { id: "p2", name: "Armchair" },
      { id: "p3", name: "Lamp" },
    ]);

    const response = await get("/api/v1/products");

    expect(idsOf(response.body)).toEqual(["p2", "p3", "p1"]);
  });

  it("pages by number with a total", async () => {
    await insertProducts(
      ["A", "B", "C", "D", "E"].map((name, index) => ({
        id: `p${index}`,
        name,
      })),
    );

    const response = await get("/api/v1/products?pageSize=2&page=3");

    expect(idsOf(response.body)).toEqual(["p4"]);
    expect(response.body.pagination).toEqual({
      page: 3,
      pageSize: 2,
      totalItems: 5,
      totalPages: 3,
      totalItemsCapped: false,
      nextCursor: null,
    });
  });

  describe("cursor pagination", () => {
    // Stock repeats, so the id has to break ties for nothing to be skipped
    // or repeated between pages.
    beforeEach(async () => {
      await insertProducts([
        { id: "p1", name: "One", inStock: 5 },
        { id: "p2", name: "Two", inStock: 0 },
        { id: "p3", name: "Three", inStock: 5 },
        {
          id: "p4",
          name: "Four",
          inStock: -2,
          allowSellingWhenOutOfStock: true,
        },
        { id: "p5", name: "Five", inStock: 5 },
      ]);
    });

    it("reaches every product once when sorted by stock", async () => {
      const ids = await collectAllPages(
        "/api/v1/products?pageSize=2&sortBy=inStock&sortOrder=desc",
      );

      expect(ids).toEqual(["p5", "p3", "p1", "p2", "p4"]);
    });

    it("reaches every product once when sorted by name", async () => {
      const ids = await collectAllPages(
        "/api/v1/products?pageSize=2&sortBy=name&sortOrder=asc",
      );

      expect(ids).toEqual(["p5", "p4", "p1", "p3", "p2"]);
    });

    it("has no page number or total on cursor pages", async () => {
      const first = await get("/api/v1/products?pageSize=2");
      const second = await get(
        `/api/v1/products?pageSize=2&cursor=${encodeURIComponent(first.body.pagination.nextCursor)}`,
      );

      expect(second.body.pagination).toEqual({
        pageSize: 2,
        nextCursor: expect.any(String),
      });
    });

    it("keeps the filters for cursor pages", async () => {
      await insertProducts([
        { id: "c1", name: "Chair", category: "furniture" },
        { id: "c2", name: "Desk", category: "furniture" },
        { id: "c3", name: "Shelf", category: "furniture" },
      ]);

      const ids = await collectAllPages(
        "/api/v1/products?pageSize=2&category=furniture",
      );

      expect(ids).toEqual(["c1", "c2", "c3"]);
    });

    it("rejects a cursor combined with a different filter or sort", async () => {
      const first = await get("/api/v1/products?pageSize=2");
      const cursor = encodeURIComponent(first.body.pagination.nextCursor);

      for (const query of ["category=furniture", "sortBy=inStock"]) {
        const response = await get(
          `/api/v1/products?${query}&cursor=${cursor}`,
        );

        expect(response.status).toBe(400);
        expect(response.body.error.code).toBe("CURSOR_MISMATCH");
      }
    });

    it("rejects a cursor together with a page number", async () => {
      const first = await get("/api/v1/products?pageSize=2");
      const response = await get(
        `/api/v1/products?page=2&cursor=${encodeURIComponent(first.body.pagination.nextCursor)}`,
      );

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
    });

    it.each([
      ["not base64 JSON", "not-a-cursor"],
      [
        "a stock sort with a text value",
        Buffer.from(
          JSON.stringify({
            sortBy: "inStock",
            sortOrder: "asc",
            value: "five",
            id: "p1",
          }),
        ).toString("base64url"),
      ],
    ])("rejects a cursor that is %s", async (_label, cursor) => {
      const response = await get(`/api/v1/products?cursor=${cursor}`);

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("INVALID_CURSOR");
    });
  });

  describe("filters", () => {
    beforeEach(async () => {
      await insertProducts([
        {
          id: "p1",
          name: "Oak Table",
          shortDescription: "Solid oak",
          category: "furniture",
        },
        {
          id: "p2",
          name: "Headphones",
          shortDescription: "Noise cancelling",
          category: "electronics",
        },
        {
          id: "p3",
          name: "Desk Lamp",
          shortDescription: "100% LED",
          category: null,
        },
      ]);
    });

    it("filters by category and still counts", async () => {
      const response = await get("/api/v1/products?category=electronics");

      expect(idsOf(response.body)).toEqual(["p2"]);
      expect(response.body.pagination.totalItems).toBe(1);
    });

    it("finds products without a category", async () => {
      const response = await get("/api/v1/products?category=none");

      expect(idsOf(response.body)).toEqual(["p3"]);
    });

    it("searches name and description without counting", async () => {
      const response = await get("/api/v1/products?search=OAK");

      expect(idsOf(response.body)).toEqual(["p1"]);
      expect(response.body.pagination).toEqual({
        page: 1,
        pageSize: 20,
        nextCursor: null,
      });
    });

    it("filters by name only", async () => {
      const response = await get("/api/v1/products?name=cancelling");

      expect(idsOf(response.body)).toEqual([]);
    });

    it("matches LIKE wildcards literally", async () => {
      const response = await get(
        `/api/v1/products?search=${encodeURIComponent("%")}`,
      );

      expect(idsOf(response.body)).toEqual(["p3"]);
    });

    it("filters by description only, without counting", async () => {
      const byDescription = await get("/api/v1/products?description=oak");
      const notTheName = await get("/api/v1/products?description=headphones");

      expect(idsOf(byDescription.body)).toEqual(["p1"]);
      expect(byDescription.body.pagination).toEqual({
        page: 1,
        pageSize: 20,
        nextCursor: null,
      });
      expect(idsOf(notTheName.body)).toEqual([]);
    });

    it("rejects an unknown category", async () => {
      const response = await get("/api/v1/products?category=toys");

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("availability", () => {
    beforeEach(async () => {
      await insertProducts([
        { id: "stocked", name: "A", inStock: 3 },
        {
          id: "made-to-order",
          name: "B",
          inStock: 0,
          allowSellingWhenOutOfStock: true,
        },
        {
          id: "oversold",
          name: "C",
          inStock: -2,
          allowSellingWhenOutOfStock: true,
        },
        { id: "gone", name: "D", inStock: 0 },
        // Has stock, so it is in stock whatever the flag says.
        {
          id: "stocked-and-orderable",
          name: "E",
          inStock: 1,
          allowSellingWhenOutOfStock: true,
        },
      ]);
    });

    it.each([
      ["in_stock", ["stocked", "stocked-and-orderable"]],
      ["backorder", ["made-to-order", "oversold"]],
      ["sold_out", ["gone"]],
    ])("finds %s products, with a total", async (availability, ids) => {
      const response = await get(
        `/api/v1/products?availability=${availability}`,
      );

      expect(idsOf(response.body)).toEqual(ids);
      expect(response.body.pagination.totalItems).toBe(ids.length);
    });

    it("keeps the availability for cursor pages", async () => {
      const first = await get(
        "/api/v1/products?pageSize=1&availability=backorder",
      );
      const second = await get(
        `/api/v1/products?pageSize=1&cursor=${encodeURIComponent(first.body.pagination.nextCursor)}`,
      );

      expect(idsOf(first.body)).toEqual(["made-to-order"]);
      expect(idsOf(second.body)).toEqual(["oversold"]);
      expect(second.body.pagination.nextCursor).toBeNull();
    });

    it("rejects an unknown availability", async () => {
      const response = await get("/api/v1/products?availability=soon");

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
    });
  });
});
