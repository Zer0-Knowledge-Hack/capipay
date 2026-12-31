import { discounted, formatUsdc, MAX_DISCOUNT_PERCENT, MAX_ITEM_QUANTITY, parsePaymentAmount, parseUsdc, validateSessionTtl } from "@capipay/domain";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { ApiError, canSeeStore, clientIp, enforce, readJson, type AppEnv } from "./app";
import { newId, sha256Hex } from "./auth";
import { cartBody, currentPrice, priceCart } from "./carts";
import {
  MAX_PRODUCTS,
  type CatalogRepository,
  type Offer,
  type Product,
  type ProductInput,
  type ProductWrite,
  type StoreVariant,
} from "./catalog-repository";
import type { RateLimiter } from "./env";
import type { CheckoutSession, SessionRepository } from "./session-repository";
import { createOnce, idempotencyKey, insertSession } from "./sessions";

export interface CatalogRouteDeps {
  merchant: MiddlewareHandler<AppEnv>;
  manager: MiddlewareHandler<AppEnv>;
  staff: MiddlewareHandler<AppEnv>;
  catalog: CatalogRepository;
}

const MAX_PHOTO_BYTES = 400_000;

export const productBody = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(1000).default(""),
  category: z.string().trim().max(50).nullable().default(null),
  // `discounted` checks it: this only describes it.
  discount_percent: z.number().meta({ type: "integer", minimum: 0, maximum: MAX_DISCOUNT_PERCENT }).default(0),
  discount_ends_at: z.iso.datetime({ offset: true }).nullable().default(null),
  variants: z
    .array(z.object({ id: z.string().optional(), name: z.string().trim().max(60), price: z.string() }))
    .min(1)
    .max(20),
});

export const settingsBody = z.object({
  price: z.string().nullable().optional(),
  stock: z.number().int().min(0).max(1_000_000).nullable().optional(),
  /** The count that the person saw. A sale may have changed it since. */
  expected_stock: z.number().int().nullable().optional(),
  available: z.boolean().optional(),
});

/** What a buyer sends from the shop. */
export const shopSessionBody = z.object({ items: cartBody, expected_total: z.string().optional() });

function toInput(body: z.infer<typeof productBody>): ProductInput {
  // Refuses a discount that is out of range.
  discounted(0n, body.discount_percent);
  return {
    name: body.name,
    description: body.description,
    category: body.category || null,
    discountPercent: body.discount_percent,
    discountEndsAt: body.discount_ends_at === null ? null : new Date(body.discount_ends_at),
    variants: body.variants.map((v) => ({ id: v.id ?? newId("var"), isNew: v.id === undefined, name: v.name, price: parsePaymentAmount(v.price) })),
  };
}

const notFound = (what: string) => new ApiError(404, "not_found", `${what} not found`);

function assertSaved(result: ProductWrite): void {
  if (result === "not_found") throw notFound("Product");
  if (result === "invalid_variant") throw new ApiError(422, "invalid_variant", "A variant does not belong to this product");
  if (result === "too_many") throw new ApiError(422, "too_many_products", `An account has up to ${MAX_PRODUCTS} products`);
}

/** The type of an image, read from its first bytes: what the client says is not trusted. */
function imageType(data: Uint8Array): string | null {
  const starts = (at: number, bytes: number[]) => bytes.every((byte, i) => data[at + i] === byte);
  if (starts(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts(0, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts(0, [0x52, 0x49, 0x46, 0x46]) && starts(8, [0x57, 0x45, 0x42, 0x50])) return "image/webp";
  return null;
}

/** What a store sells now, as a buyer or a cashier sees it. */
function offersJson(offers: Offer[], now: Date) {
  const products = new Map<
    string,
    { id: string; name: string; description: string; category: string | null; photo_id: string | null; discount_percent: number; variants: object[] }
  >();
  for (const offer of offers) {
    const { percent, price } = currentPrice(offer, now);
    const { productId: id, name, description, category, photoId: photo_id } = offer;
    const product = products.get(id) ?? { id, name, description, category, photo_id, discount_percent: percent, variants: [] };
    products.set(id, product);
    product.variants.push({
      id: offer.variantId,
      name: offer.variantName,
      price: formatUsdc(price),
      list_price: formatUsdc(offer.price),
      max_quantity: Math.min(offer.left ?? MAX_ITEM_QUANTITY, MAX_ITEM_QUANTITY),
    });
  }
  return [...products.values()];
}

/** The cache of the Workers runtime, as far as it is used here. */
interface Cache {
  match(url: string): Promise<Response | undefined>;
  put(url: string, response: Response): Promise<void>;
}

/** Lets the answer leave before `work` ends. There is no execution context outside Workers. */
function inBackground(c: Context, work: Promise<void>): void {
  try {
    c.executionCtx.waitUntil(work);
  } catch {
    void work;
  }
}

export function mountCatalogRoutes(app: Hono<AppEnv>, { merchant, manager, staff, catalog }: CatalogRouteDeps): void {
  const settingsJson = (s: StoreVariant) => ({
    store_id: s.storeId,
    variant_id: s.variantId,
    price: s.price === null ? null : formatUsdc(s.price),
    stock: s.stock,
    available: s.available,
  });
  const productJson = (c: Context<AppEnv>, p: Product) => ({
    id: p.id,
    name: p.name,
    description: p.description,
    category: p.category,
    discount_percent: p.discountPercent,
    discount_ends_at: p.discountEndsAt?.toISOString() ?? null,
    photo_id: p.photoId,
    variants: p.variants.map((v) => ({ id: v.id, name: v.name, price: formatUsdc(v.price) })),
    stores: p.stores.filter((s) => canSeeStore(c, s.storeId)).map(settingsJson),
  });
  const current = async (c: Context<AppEnv>, id: string) => {
    const product = await catalog.getProduct(c.get("accountId"), id);
    if (!product) throw notFound("Product");
    return productJson(c, product);
  };

  app.get("/v1/products", staff, async (c) => c.json({ data: (await catalog.listProducts(c.get("accountId"))).map((p) => productJson(c, p)) }));

  app.post("/v1/products", merchant, async (c) => {
    const input = toInput(await readJson(c, productBody));
    const accountId = c.get("accountId");
    const key = idempotencyKey(c);
    // The key gives the ID, so a request whose answer got lost never makes a second product. What was sent last stays.
    const id = key === undefined ? newId("prod") : `prod_${(await sha256Hex(`${accountId}:${key}`)).slice(0, 32)}`;
    const result = await catalog.createProduct(accountId, id, input);
    assertSaved(result === "exists" ? await catalog.updateProduct(accountId, id, input) : result);
    return c.json(await current(c, id), 201);
  });

  app.put("/v1/products/:id", merchant, async (c) => {
    const id = c.req.param("id");
    assertSaved(await catalog.updateProduct(c.get("accountId"), id, toInput(await readJson(c, productBody))));
    return c.json(await current(c, id));
  });

  app.post("/v1/products/:id/archive", merchant, async (c) => {
    if (!(await catalog.archiveProduct(c.get("accountId"), c.req.param("id")))) throw notFound("Product");
    return c.json({ archived: true });
  });

  app.put("/v1/products/:id/photo", merchant, bodyLimit({ maxSize: MAX_PHOTO_BYTES }), async (c) => {
    const data = new Uint8Array(await c.req.arrayBuffer());
    const contentType = imageType(data);
    if (contentType === null) throw new ApiError(422, "invalid_photo", "The photo must be a JPEG, PNG or WebP image");
    const id = newId("photo");
    if (!(await catalog.setPhoto(c.get("accountId"), c.req.param("id"), { id, contentType, data }))) throw notFound("Product");
    return c.json({ photo_id: id });
  });

  app.get("/v1/stores/:id/offers", staff, async (c) => {
    const [accountId, storeId] = [c.get("accountId"), c.req.param("id")];
    if (!canSeeStore(c, storeId) || !(await catalog.ownsStore(accountId, storeId))) throw notFound("Store");
    return c.json({ data: offersJson(await catalog.listOffers(accountId, storeId), new Date()) });
  });

  app.patch("/v1/stores/:store/variants/:variant", manager, async (c) => {
    const body = await readJson(c, settingsBody);
    const storeId = c.req.param("store");
    if (!canSeeStore(c, storeId)) throw notFound("Store or variant");
    const result = await catalog.setStoreVariant(c.get("accountId"), storeId, c.req.param("variant"), {
      price: typeof body.price === "string" ? parsePaymentAmount(body.price) : body.price,
      stock: body.stock === undefined ? undefined : { count: body.stock, expected: body.expected_stock },
      available: body.available,
    });
    if (result === "not_found") throw notFound("Store or variant");
    if (result === "stock_changed") throw new ApiError(409, "stock_changed", "The stock changed since you opened it. Check it again");
    return c.json(settingsJson(result));
  });
}

export interface ShopRouteDeps {
  catalog: CatalogRepository;
  sessions: SessionRepository;
  /** Opens a session for the buyer to pay, as a payment link does. */
  open(session: CheckoutSession): Promise<object>;
  viewLimiter: RateLimiter;
  photoLimiter: RateLimiter;
  /** The same three limits as opening a payment link. */
  openIpLimiter: RateLimiter;
  openLinkLimiter: RateLimiter;
  linkSessionLimiter: RateLimiter;
  now: () => Date;
}

/** What a buyer sees of a store, without an account. */
export function mountShopRoutes(app: Hono<AppEnv>, deps: ShopRouteDeps): void {
  const { catalog, sessions, now } = deps;
  const findShop = async (id: string) => {
    const shop = await catalog.findShop(id);
    if (!shop) throw notFound("Shop");
    return shop;
  };

  app.get("/v1/public/shops/:id", async (c) => {
    // Its own count: looking at shops never uses up the requests of somebody who is paying from the same IP.
    await enforce(deps.viewLimiter, `shop:${clientIp(c)}`);
    const shop = await findShop(c.req.param("id"));
    const offers = await catalog.listOffers(shop.accountId, shop.storeId);
    return c.json({
      store: { id: shop.storeId, name: shop.name, business: shop.business, country: shop.country, description: shop.description },
      products: offersJson(offers, now()),
    });
  });

  app.post("/v1/public/shops/:id/sessions", async (c) => {
    const ip = clientIp(c);
    const id = c.req.param("id");
    await enforce(deps.openIpLimiter, ip);
    await enforce(deps.openLinkLimiter, `${ip}:${id}`);
    const body = await readJson(c, shopSessionBody);
    const shop = await findShop(id);
    await enforce(deps.linkSessionLimiter, shop.storeId);
    const { accountId, storeId } = shop;
    const key = idempotencyKey(c);
    // Its own space of keys: a buyer never reaches a sale that the merchant made with the same one.
    const idempotency =
      key === undefined ? null : { key: `shop:${storeId}:${key}`, fingerprint: await sha256Hex(JSON.stringify([body.items, body.expected_total])) };
    const { session } = await createOnce({ sessions, now }, accountId, idempotency, async () => {
      const { amount, items } = await priceCart(catalog, { accountId, storeId, cart: body.items, now: now() });
      if (body.expected_total !== undefined && parseUsdc(body.expected_total) !== amount) {
        throw new ApiError(409, "price_changed", "The prices changed. Check the cart again");
      }
      return insertSession(
        { sessions, now },
        { accountId, storeId, paymentLinkId: null, createdBy: null, amount, items, ttlSeconds: validateSessionTtl(undefined), idempotency },
      );
    });
    return c.json(await deps.open(session), 201);
  });

  app.get("/v1/public/product_photos/:id", async (c) => {
    await enforce(deps.photoLimiter, clientIp(c));
    // Each photo is read from Postgres once per Cloudflare location. The cache only exists in the Workers runtime.
    const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
    // It only saves work: when it fails, the photo comes from Postgres as if it was not there.
    const cached = await cache?.match(c.req.url).catch(() => undefined);
    if (cached) return cached;
    const photo = await catalog.findPhoto(c.req.param("id"));
    if (!photo) throw notFound("Photo");
    const res = new Response(photo.data as Uint8Array<ArrayBuffer>, {
      headers: {
        "content-type": photo.contentType,
        "cache-control": "public, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'",
      },
    });
    if (cache)
      inBackground(
        c,
        cache.put(c.req.url, res.clone() as Response).catch(() => {}),
      );
    return res;
  });
}
