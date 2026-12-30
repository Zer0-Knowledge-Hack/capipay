import { describe, expect, test } from "bun:test";
import { useApi } from "./api";
import { browser } from "./browser";
import { hasDatabase } from "./db";
import { fakeGoogle } from "./google-keys";

const google = await fakeGoogle();
const api = useApi({ googleKeys: async () => [google.publicKey] });
const code = (res: { status: number; body: any }) => [res.status, res.body.error?.code];
const LATTE = {
  name: "Latte",
  description: "With oat milk",
  category: "Coffee",
  variants: [
    { name: "Small", price: "4.00" },
    { name: "Large", price: "5.00" },
  ],
};
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

/** A merchant with one store open to the public and a latte in two sizes. */
async function shop() {
  const { api_key: key, account } = await api.newMerchant();
  const main = (await api.call("GET", "/v1/stores", key)).body.data[0].id as string;
  expect((await api.call("PATCH", `/v1/stores/${main}`, key, { shop_enabled: true })).body.shop_enabled).toBe(true);
  const latte = (await api.call("POST", "/v1/products", key, LATTE)).body;
  const [small, large] = latte.variants.map((v: any) => v.id) as [string, string];
  const at = (variant: string, settings: object, store = main) => api.call("PATCH", `/v1/stores/${store}/variants/${variant}`, key, settings);
  const view = async (store = main) => (await api.call("GET", `/v1/public/shops/${store}`)).body;
  const buy = (items: object[], expected_total?: string, store = main) =>
    api.call("POST", `/v1/public/shops/${store}/sessions`, undefined, { items, ...(expected_total && { expected_total }) });
  return { key, account, main, latte, small, large, at, view, buy };
}

describe.skipIf(!hasDatabase)("products", () => {
  test("keep their variants, and a change leaves the ones that stay with their ID", async () => {
    const { key, latte, small } = await shop();
    expect(latte).toMatchObject({
      name: "Latte",
      category: "Coffee",
      discount_percent: 0,
      photo_id: null,
      variants: [
        { name: "Small", price: "4.00" },
        { name: "Large", price: "5.00" },
      ],
    });
    const changed = await api.call("PUT", `/v1/products/${latte.id}`, key, {
      name: "Oat latte",
      variants: [
        { name: "Giant", price: "6.00" },
        { id: small, name: "Small", price: "4.20" },
      ],
    });
    expect(changed.status).toBe(200);
    expect(changed.body.variants.map((v: any) => [v.name, v.price])).toEqual([
      ["Giant", "6.00"],
      ["Small", "4.20"],
    ]);
    expect(changed.body.variants[1].id).toBe(small);
    expect([changed.body.category, changed.body.description]).toEqual([null, ""]);
    expect((await api.call("GET", "/v1/products", key)).body.data).toEqual([changed.body]);
    expect((await api.call("POST", `/v1/products/${latte.id}/archive`, key)).status).toBe(200);
    expect((await api.call("GET", "/v1/products", key)).body.data).toEqual([]);
  });

  test("belong to one account, and bad ones are refused", async () => {
    const a = await shop();
    const b = await shop();
    expect((await api.call("PUT", `/v1/products/${a.latte.id}`, b.key, LATTE)).status).toBe(404);
    expect((await api.call("POST", `/v1/products/${a.latte.id}/archive`, b.key)).status).toBe(404);
    expect(
      code(await api.call("PUT", `/v1/products/${b.latte.id}`, b.key, { ...LATTE, variants: [{ id: a.small, name: "x", price: "1.00" }] })),
    ).toEqual([422, "invalid_variant"]);
    expect((await api.call("PATCH", `/v1/stores/${b.main}/variants/${a.small}`, b.key, { stock: 1 })).status).toBe(404);
    expect((await api.call("PATCH", `/v1/stores/${a.main}/variants/${b.small}`, b.key, { stock: 1 })).status).toBe(404);
    expect(code(await api.call("POST", "/v1/products", a.key, { ...LATTE, discount_percent: 91 }))).toEqual([422, "invalid_discount"]);
    for (const body of [
      { ...LATTE, variants: [] },
      { ...LATTE, name: " " },
      { ...LATTE, variants: [{ name: "", price: 4 }] },
    ]) {
      expect((await api.call("POST", "/v1/products", a.key, body)).status).toBe(400);
    }
    expect(code(await api.call("POST", "/v1/products", a.key, { ...LATTE, variants: [{ name: "", price: "0.05" }] }))).toEqual([
      422,
      "invalid_amount",
    ]);
    expect((await a.at(a.small, { stock: -1 })).status).toBe(400);
  });

  test("cannot name the same variant twice", async () => {
    const { key, latte, small } = await shop();
    const twice = [
      { id: small, name: "a", price: "1.00" },
      { id: small, name: "b", price: "2.00" },
    ];
    expect(code(await api.call("PUT", `/v1/products/${latte.id}`, key, { ...LATTE, variants: twice }))).toEqual([422, "invalid_variant"]);
  });

  test("have a photo, which is really an image", async () => {
    const { key, latte, view } = await shop();
    const put = (body: Uint8Array) => api.raw("PUT", `/v1/products/${latte.id}/photo`, { authorization: `Bearer ${key}` }, body);
    expect((await put(new TextEncoder().encode("<svg onload=alert(1)>"))).status).toBe(422);
    expect((await put(new Uint8Array(400_001).fill(1))).status).toBe(413);
    const first = ((await (await put(PNG)).json()) as any).photo_id;
    const photo = await api.raw("GET", `/v1/public/product_photos/${first}`);
    expect([photo.status, photo.headers.get("content-type"), photo.headers.get("x-content-type-options")]).toEqual([200, "image/png", "nosniff"]);
    expect(photo.headers.get("cache-control")).toContain("immutable");
    expect(new Uint8Array(await photo.arrayBuffer())).toEqual(PNG);
    const second = ((await (await put(PNG)).json()) as any).photo_id;
    expect(second).not.toBe(first);
    expect((await view()).products[0].photo_id).toBe(second);
    expect((await api.raw("GET", `/v1/public/product_photos/${first}`)).status).toBe(404);
  });

  test("a manager sets prices and stock only at their stores, and a cashier only reads", async () => {
    const owner = browser(api, google);
    const { storeId } = await owner.owner("cat-1");
    const main = (await owner.call("GET", "/v1/stores")).body.data[0].id;
    const product = (await owner.call("POST", "/v1/products", LATTE)).body;
    const variant = product.variants[0].id;
    const join = async (role: string) => {
      const { body } = await owner.call("POST", "/v1/members/invitations", { name: role, role, store_ids: [storeId] });
      const page = browser(api, google);
      await page.call("POST", "/v1/auth/invitation/accept", { token: body.token, pin: "402918" });
      return page;
    };
    const [manager, cashier] = [await join("manager"), await join("cashier")];
    await owner.call("PATCH", `/v1/stores/${main}/variants/${variant}`, { price: "9.00" });
    expect((await manager.call("PATCH", `/v1/stores/${storeId}/variants/${variant}`, { price: "3.50", stock: 4 })).status).toBe(200);
    expect((await manager.call("PATCH", `/v1/stores/${main}/variants/${variant}`, { price: "1.00" })).status).toBe(404);
    expect((await manager.call("POST", "/v1/products", LATTE)).status).toBe(403);
    expect((await cashier.call("PATCH", `/v1/stores/${storeId}/variants/${variant}`, { stock: 9 })).status).toBe(403);
    const seen = (await cashier.call("GET", "/v1/products")).body.data[0];
    expect(seen.stores).toEqual([{ store_id: storeId, variant_id: variant, price: "3.50", stock: 4, available: true }]);
  });
});

describe.skipIf(!hasDatabase)("the shop", () => {
  test("shows only a store that is open, with its own prices and the discount", async () => {
    const { key, main, latte, small, large, at, view } = await shop();
    await at(small, { price: "3.00" });
    await at(large, { available: false });
    await api.call("PUT", `/v1/products/${latte.id}`, key, { ...LATTE, discount_percent: 10, variants: latte.variants });
    const page = await view();
    expect(page.store).toEqual({ id: main, name: "Cafe Lima", business: "Cafe Lima", country: null, description: "" });
    expect(page.products).toEqual([
      {
        id: latte.id,
        name: "Latte",
        description: "With oat milk",
        category: "Coffee",
        photo_id: null,
        discount_percent: 10,
        variants: [{ id: small, name: "Small", price: "2.70", list_price: "3.00", max_quantity: 99 }],
      },
    ]);
    await api.call("PUT", `/v1/products/${latte.id}`, key, {
      ...LATTE,
      discount_percent: 10,
      discount_ends_at: "2026-01-01T00:00:00Z",
      variants: latte.variants,
    });
    expect((await view()).products[0]).toMatchObject({ discount_percent: 0, variants: [{ price: "3.00", list_price: "3.00" }] });
    await api.call("PATCH", `/v1/stores/${main}`, key, { shop_enabled: false });
    expect((await api.call("GET", `/v1/public/shops/${main}`)).status).toBe(404);
    expect((await api.call("POST", `/v1/public/shops/${main}/sessions`, undefined, { items: [{ variant_id: small, quantity: 1 }] })).status).toBe(
      404,
    );
  });

  test("staff see what their store sells even when it is not open to the public", async () => {
    const { key, main, small, view } = await shop();
    const { products } = await view();
    await api.call("PATCH", `/v1/stores/${main}`, key, { shop_enabled: false });
    expect((await api.call("GET", `/v1/stores/${main}/offers`, key)).body).toEqual({ data: products });
    expect(products[0].variants[0].id).toBe(small);
    const other = await shop();
    expect((await api.call("GET", `/v1/stores/${main}/offers`, other.key)).status).toBe(404);
  });

  test("needs a payout address to open", async () => {
    const { api_key } = await api.newAccount();
    const store = (await api.call("GET", "/v1/stores", api_key)).body.data[0].id;
    expect(code(await api.call("PATCH", `/v1/stores/${store}`, api_key, { shop_enabled: true }))).toEqual([422, "payout_address_required"]);
  });

  test("a cart is one payment, and the API works out the total", async () => {
    const { key, main, small, large, buy } = await shop();
    const items = [
      { variant_id: small, quantity: 2 },
      { variant_id: large, quantity: 1 },
    ];
    const res = await buy(items, "13.00");
    expect([res.status, res.body.amount, res.body.status]).toEqual([201, "13.00", "pending"]);
    expect(res.body.instructions.amount).toBe("13.00");
    const lines = [
      { name: "Latte", variant_name: "Small", unit_price: "4.00", quantity: 2 },
      { name: "Latte", variant_name: "Large", unit_price: "5.00", quantity: 1 },
    ];
    expect(res.body.items).toEqual(lines);
    const sale = (await api.call("GET", `/v1/checkout_sessions/${res.body.id}`, key)).body;
    expect([sale.store_id, sale.items]).toEqual([main, lines]);
    expect(code(await buy(items, "1.00"))).toEqual([409, "price_changed"]);
    const link = (await api.call("POST", "/v1/checkout_sessions", key, { amount: "1.00" })).body;
    expect(link.items).toBeNull();
  });

  test("refuses what this store does not sell", async () => {
    const { small, large, at, buy } = await shop();
    const other = await shop();
    await at(large, { available: false });
    for (const id of [large, other.small, "var_nothing"])
      expect(code(await buy([{ variant_id: id, quantity: 1 }]))).toEqual([422, "item_unavailable"]);
    expect(code(await buy([{ variant_id: small, quantity: 100 }]))).toEqual([422, "invalid_cart"]);
    expect(
      code(
        await buy([
          { variant_id: small, quantity: 1 },
          { variant_id: small, quantity: 1 },
        ]),
      ),
    ).toEqual([422, "invalid_cart"]);
    expect(code(await buy([]))).toEqual([422, "invalid_cart"]);
  });

  test("staff charge a cart too, at their store's prices", async () => {
    const { key, main, small, at } = await shop();
    await at(small, { price: "3.00" });
    const sale = (body: object, headers = {}) => api.call("POST", "/v1/checkout_sessions", key, body, headers);
    const items = [{ variant_id: small, quantity: 3 }];
    expect((await sale({ items })).body).toMatchObject({ amount: "9.00", store_id: main });
    expect((await sale({ items, amount: "1.00" })).status).toBe(400);
    expect((await sale({})).status).toBe(400);
    const first = await sale({ items }, { "idempotency-key": "k1" });
    expect((await sale({ items }, { "idempotency-key": "k1" })).body.id).toBe(first.body.id);
    expect(code(await sale({ items: [{ variant_id: small, quantity: 4 }] }, { "idempotency-key": "k1" }))).toEqual([422, "idempotency_key_reused"]);
  });
});

describe.skipIf(!hasDatabase)("stock", () => {
  const status = (id: string, to: string) => api.db.sql()`update checkout_sessions set status = ${to} where id = ${id}`;
  const left = async (s: Awaited<ReturnType<typeof shop>>) => (await s.view()).products[0]?.variants[0]?.max_quantity;

  test("is held while a cart can be paid, taken when it is paid and given back when it expires", async () => {
    const s = await shop();
    await s.at(s.small, { stock: 5 });
    const one = (await s.buy([{ variant_id: s.small, quantity: 2 }])).body;
    const two = (await s.buy([{ variant_id: s.small, quantity: 3 }])).body;
    expect(await left(s)).toBe(0);
    expect(code(await s.buy([{ variant_id: s.small, quantity: 1 }]))).toEqual([422, "out_of_stock"]);
    await status(one.id, "paid");
    await status(two.id, "expired");
    expect(await left(s)).toBe(3);
    await status(one.id, "refunded");
    const kept = (await api.call("GET", "/v1/products", s.key)).body.data[0].stores[0].stock;
    expect(kept).toBe(3);
  });

  test("a change of price leaves the stock alone, and an old count never replaces a new one", async () => {
    const s = await shop();
    expect((await s.at(s.small, { stock: 5 })).body).toEqual({ store_id: s.main, variant_id: s.small, price: null, stock: 5, available: true });
    const sale = (await s.buy([{ variant_id: s.small, quantity: 2 }])).body;
    await status(sale.id, "paid");
    expect((await s.at(s.small, { price: "3.00" })).body).toMatchObject({ price: "3.00", stock: 3, available: true });
    expect(code(await s.at(s.small, { stock: 10, expected_stock: 5 }))).toEqual([409, "stock_changed"]);
    expect((await s.at(s.small, { stock: 10, expected_stock: 3 })).body.stock).toBe(10);
    expect((await s.at(s.small, { stock: null, available: false })).body).toMatchObject({ price: "3.00", stock: null, available: false });
    expect(code(await s.at(s.large, { stock: 1, expected_stock: 4 }))).toEqual([409, "stock_changed"]);
    expect((await s.at(s.large, { stock: 1, expected_stock: null })).status).toBe(200);
  });

  test("two requests with the same key for the last one are the same sale", async () => {
    const s = await shop();
    await s.at(s.small, { stock: 1 });
    const body = { items: [{ variant_id: s.small, quantity: 1 }] };
    const both = await Promise.all([1, 2, 3].map(() => api.call("POST", "/v1/checkout_sessions", s.key, body, { "idempotency-key": "last" })));
    expect(both.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(new Set(both.map((r) => r.body.id)).size).toBe(1);
  });

  test("two buyers at the same time never get the last one both", async () => {
    const s = await shop();
    await s.at(s.small, { stock: 1 });
    const results = await Promise.all([1, 2, 3, 4].map(() => s.buy([{ variant_id: s.small, quantity: 1 }])));
    expect(results.map((r) => r.status).sort()).toEqual([201, 422, 422, 422]);
  });
});

describe.skipIf(!hasDatabase)("an answer that got lost", () => {
  test("a buyer who tries again gets the same payment, even of the last units", async () => {
    const { main, small, at, account } = await shop();
    await at(small, { stock: 2 });
    const buy = (quantity: number, key = "try-1") =>
      api.call("POST", `/v1/public/shops/${main}/sessions`, undefined, { items: [{ variant_id: small, quantity }] }, { "idempotency-key": key });
    const first = await buy(2);
    expect(first.status).toBe(201);
    const again = await buy(2);
    expect([again.status, again.body.id, again.body.status]).toEqual([201, first.body.id, first.body.status]);
    const different = await buy(1);
    expect([different.status, different.body.error.code]).toEqual([422, "idempotency_key_reused"]);
    expect((await buy(2, "try-2")).body.error.code).toBe("out_of_stock");
    expect((await buy(2, "")).status).toBe(400);
    const [{ count }] = (await api.db.sql()`select count(*)::integer as count from checkout_sessions where account_id = ${account.id}`) as any;
    expect(count).toBe(1);
  });

  test("a stranger cannot read a sale of the merchant with its key", async () => {
    const { key, main, small } = await shop();
    const items = [{ variant_id: small, quantity: 1 }];
    const own = await api.call("POST", "/v1/checkout_sessions", key, { items, store_id: main }, { "idempotency-key": "k" });
    const stranger = await api.call("POST", `/v1/public/shops/${main}/sessions`, undefined, { items }, { "idempotency-key": "k" });
    expect([own.status, stranger.status]).toEqual([201, 201]);
    expect(stranger.body.id).not.toBe(own.body.id);
  });

  test("a product that is created again is the same one, with what was sent last", async () => {
    const { key } = await shop();
    const create = (name: string, by = key) => api.call("POST", "/v1/products", by, { ...LATTE, name }, { "idempotency-key": "new-1" });
    const first = await create("Mocha");
    const again = await create("Mocha grande");
    expect([again.status, again.body.id, again.body.name]).toEqual([201, first.body.id, "Mocha grande"]);
    expect((await api.call("GET", "/v1/products", key)).body.data).toHaveLength(2);
    const both = await Promise.all([1, 2, 3].map(() => api.call("POST", "/v1/products", key, LATTE, { "idempotency-key": "at-once" })));
    expect(both.map((r) => [r.status, r.body.id])).toEqual(both.map(() => [201, both[0]!.body.id]));
    const other = await shop();
    expect((await create("Mocha", other.key)).body.id).not.toBe(first.body.id);
  });
});

describe.skipIf(!hasDatabase)("the cache of photos", () => {
  test("serves a photo, and one that fails never hides it", async () => {
    const { key, latte } = await shop();
    const { photo_id } = (await (await api.raw("PUT", `/v1/products/${latte.id}/photo`, { authorization: `Bearer ${key}` }, PNG)).json()) as any;
    const get = () => api.raw("GET", `/v1/public/product_photos/${photo_id}`);
    const holder = globalThis as { caches?: unknown };
    const before = holder.caches;
    try {
      const broken = async () => {
        throw new Error("cache down");
      };
      holder.caches = { default: { match: broken, put: broken } };
      expect((await get()).status).toBe(200);
      const kept = new Map<string, Response>();
      holder.caches = {
        default: { match: async (url: string) => kept.get(url)?.clone(), put: async (url: string, res: Response) => void kept.set(url, res) },
      };
      await get();
      expect(kept.size).toBe(1);
      expect(new Uint8Array(await (await get()).arrayBuffer())).toEqual(PNG);
    } finally {
      holder.caches = before;
    }
  });
});
