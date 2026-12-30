import type { Sql, TransactionSql } from "postgres";

export interface ProductInput {
  name: string;
  description: string;
  category: string | null;
  discountPercent: number;
  discountEndsAt: Date | null;
  /** In the order they are shown. One with an ID already exists. */
  variants: { id: string; isNew: boolean; name: string; price: bigint }[];
}

export interface StoreVariant {
  storeId: string;
  variantId: string;
  /** Null: the general price. */
  price: bigint | null;
  /** Null: not counted. */
  stock: number | null;
  available: boolean;
}

export interface Product {
  id: string;
  name: string;
  description: string;
  category: string | null;
  discountPercent: number;
  discountEndsAt: Date | null;
  photoId: string | null;
  variants: { id: string; name: string; price: bigint }[];
  stores: StoreVariant[];
}

export interface StoreVariantChanges {
  price?: bigint | null | undefined;
  stock?: { count: number | null; expected?: number | null | undefined } | undefined;
  available?: boolean | undefined;
}

/** One variant as a store sells it, before the discount. */
export interface Offer {
  productId: string;
  variantId: string;
  name: string;
  description: string;
  category: string | null;
  variantName: string;
  photoId: string | null;
  price: bigint;
  discountPercent: number;
  discountEndsAt: Date | null;
  /** What is left after the open carts. Null: not counted. */
  left: number | null;
}

export interface Shop {
  storeId: string;
  accountId: string;
  name: string;
  business: string;
  country: string | null;
  description: string;
}

export type ProductWrite = "saved" | "exists" | "not_found" | "invalid_variant" | "too_many";

/** Keeps a shop page and its queries small. */
export const MAX_PRODUCTS = 300;

export interface CatalogRepository {
  createProduct(accountId: string, id: string, input: ProductInput): Promise<ProductWrite>;
  /** Replaces the product. Its variants that are not in the input are archived. */
  updateProduct(accountId: string, id: string, input: ProductInput): Promise<ProductWrite>;
  archiveProduct(accountId: string, id: string): Promise<boolean>;
  listProducts(accountId: string): Promise<Product[]>;
  getProduct(accountId: string, id: string): Promise<Product | null>;
  /** Changes only what is given. A stock with `expected` is refused when the count is another one by now. */
  setStoreVariant(
    accountId: string,
    storeId: string,
    variantId: string,
    changes: StoreVariantChanges,
  ): Promise<StoreVariant | "not_found" | "stock_changed">;
  setPhoto(accountId: string, productId: string, photo: { id: string; contentType: string; data: Uint8Array }): Promise<boolean>;
  findPhoto(id: string): Promise<{ contentType: string; data: Uint8Array } | null>;
  /** A store open to the public. */
  findShop(storeId: string): Promise<Shop | null>;
  defaultStore(accountId: string): Promise<string>;
  ownsStore(accountId: string, storeId: string): Promise<boolean>;
  /** What the store sells now: everything, or only some variants. */
  listOffers(accountId: string, storeId: string, variantIds?: string[]): Promise<Offer[]>;
}

interface ProductRow {
  id: string;
  name: string;
  description: string;
  category: string | null;
  discount_percent: number;
  discount_ends_at: Date | null;
  photo_id: string | null;
  variants: { id: string; name: string; price: string }[];
  stores: StoreVariantRow[];
}

interface StoreVariantRow {
  store_id: string;
  variant_id: string;
  price: string | null;
  stock: number | null;
  available: boolean;
}

const toStoreVariant = (row: StoreVariantRow): StoreVariant => ({
  storeId: row.store_id,
  variantId: row.variant_id,
  price: row.price === null ? null : BigInt(row.price),
  stock: row.stock,
  available: row.available,
});

const toProduct = (row: ProductRow): Product => ({
  id: row.id,
  name: row.name,
  description: row.description,
  category: row.category,
  discountPercent: row.discount_percent,
  discountEndsAt: row.discount_ends_at,
  photoId: row.photo_id,
  variants: row.variants.map((v) => ({ ...v, price: BigInt(v.price) })),
  stores: row.stores.map(toStoreVariant),
});

/** What the open carts of the store hold of each variant, as rows `(variant_id, quantity)`. */
export const heldStock = (sql: Sql, storeId: string) => sql`
  select i ->> 'variant_id' as variant_id, sum((i ->> 'quantity')::integer)::integer as quantity
  from checkout_sessions c, jsonb_array_elements(c.items) i
  where c.store_id = ${storeId} and c.items is not null and c.status in ('created', 'pending', 'partially_paid')
  group by 1
`;

export function createCatalogRepository(sql: Sql): CatalogRepository {
  /** The variants of a product, inside the transaction that already holds it. */
  async function saveVariants(tx: TransactionSql, productId: string, variants: ProductInput["variants"]): Promise<void> {
    const rows = JSON.stringify(variants.map((v, position) => ({ id: v.id, name: v.name, price: v.price.toString(), position })));
    await tx`
      insert into product_variants (id, product_id, name, price, position)
      select id, ${productId}, name, price, position
      from json_to_recordset(${rows}::text::json) as v (id text, name text, price bigint, position integer)
      on conflict (id) do update set name = excluded.name, price = excluded.price, position = excluded.position
    `;
  }

  const select = (where: ReturnType<Sql>) => sql<ProductRow[]>`
    select p.*, ph.id as photo_id,
      (select coalesce(json_agg(json_build_object('id', v.id, 'name', v.name, 'price', v.price::text) order by v.position), '[]')
       from product_variants v where v.product_id = p.id and v.archived_at is null) as variants,
      (select coalesce(json_agg(json_build_object('store_id', sv.store_id, 'variant_id', sv.variant_id, 'price', sv.price::text,
                                                  'stock', sv.stock, 'available', sv.available) order by sv.store_id, v.position), '[]')
       from store_variants sv join product_variants v on v.id = sv.variant_id
       where v.product_id = p.id and v.archived_at is null) as stores
    from products p left join product_photos ph on ph.product_id = p.id
    where p.archived_at is null and ${where}
    order by p.created_at, p.id
  `;

  return {
    async createProduct(accountId, id, input) {
      if (input.variants.some((v) => !v.isNew)) return "invalid_variant";
      return sql.begin(async (tx) => {
        const [row] = await tx`
          insert into products (id, account_id, name, description, category, discount_percent, discount_ends_at)
          select ${id}, ${accountId}, ${input.name}, ${input.description}, ${input.category}, ${input.discountPercent}, ${input.discountEndsAt}::timestamptz
          where (select count(*) from products where account_id = ${accountId} and archived_at is null) < ${MAX_PRODUCTS}
          on conflict (id) do nothing
          returning id
        `;
        if (!row) return (await tx`select 1 from products where id = ${id} and account_id = ${accountId}`).length > 0 ? "exists" : "too_many";
        await saveVariants(tx, id, input.variants);
        return "saved";
      });
    },

    async updateProduct(accountId, id, input) {
      return sql.begin(async (tx) => {
        const [product] = await tx`
          select id from products where id = ${id} and account_id = ${accountId} and archived_at is null for update
        `;
        if (!product) return "not_found";
        const current = await tx<{ id: string }[]>`select id from product_variants where product_id = ${id} and archived_at is null`;
        const known = new Set(current.map((v) => v.id));
        // `delete` also refuses the same variant twice.
        if (input.variants.some((v) => !v.isNew && !known.delete(v.id))) return "invalid_variant";
        await tx`
          update products set name = ${input.name}, description = ${input.description}, category = ${input.category},
            discount_percent = ${input.discountPercent}, discount_ends_at = ${input.discountEndsAt}
          where id = ${id}
        `;
        const kept = JSON.stringify(input.variants.map((v) => v.id));
        await tx`
          update product_variants set archived_at = clock_timestamp()
          where product_id = ${id} and archived_at is null and id not in (select json_array_elements_text(${kept}::text::json))
        `;
        await saveVariants(tx, id, input.variants);
        return "saved";
      });
    },

    async archiveProduct(accountId, id) {
      const rows = await sql`
        update products set archived_at = clock_timestamp()
        where id = ${id} and account_id = ${accountId} and archived_at is null returning id
      `;
      return rows.length > 0;
    },

    async listProducts(accountId) {
      return (await select(sql`p.account_id = ${accountId}`)).map(toProduct);
    },

    async getProduct(accountId, id) {
      const [row] = await select(sql`p.account_id = ${accountId} and p.id = ${id}`);
      return row ? toProduct(row) : null;
    },

    async setStoreVariant(accountId, storeId, variantId, { price, stock, available }) {
      return sql.begin(async (tx) => {
        const known = await tx`
          insert into store_variants (store_id, variant_id)
          select s.id, v.id
          from stores s, product_variants v join products p on p.id = v.product_id
          where s.id = ${storeId} and s.account_id = ${accountId} and v.id = ${variantId} and p.account_id = ${accountId}
            and v.archived_at is null and p.archived_at is null
          on conflict (store_id, variant_id) do update set available = store_variants.available
          returning variant_id
        `;
        if (known.length === 0) return "not_found";
        const [row] = await tx<StoreVariantRow[]>`
          update store_variants set
            price = case when ${price !== undefined} then ${price?.toString() ?? null}::bigint else price end,
            stock = case when ${stock !== undefined} then ${stock?.count ?? null}::integer else stock end,
            available = coalesce(${available ?? null}::boolean, available)
          where store_id = ${storeId} and variant_id = ${variantId}
            and (${stock?.expected === undefined} or stock is not distinct from ${stock?.expected ?? null}::integer)
          returning *
        `;
        return row ? toStoreVariant(row) : "stock_changed";
      });
    },

    async setPhoto(accountId, productId, { id, contentType, data }) {
      const rows = await sql`
        insert into product_photos (id, product_id, content_type, data)
        select ${id}, p.id, ${contentType}, ${data}::bytea from products p
        where p.id = ${productId} and p.account_id = ${accountId} and p.archived_at is null
        on conflict (product_id) do update set id = excluded.id, content_type = excluded.content_type, data = excluded.data
        returning id
      `;
      return rows.length > 0;
    },

    async findPhoto(id) {
      const [row] = await sql<{ content_type: string; data: Uint8Array }[]>`select content_type, data from product_photos where id = ${id}`;
      return row ? { contentType: row.content_type, data: row.data } : null;
    },

    async findShop(storeId) {
      const [row] = await sql<{ id: string; account_id: string; name: string; business: string; country: string | null; description: string }[]>`
        select s.id, s.account_id, s.name, s.country, s.description, a.name as business
        from stores s join accounts a on a.id = s.account_id where s.id = ${storeId} and s.shop_enabled
      `;
      return row
        ? { storeId: row.id, accountId: row.account_id, name: row.name, business: row.business, country: row.country, description: row.description }
        : null;
    },

    async defaultStore(accountId) {
      const [row] = await sql<{ id: string }[]>`select id from stores where account_id = ${accountId} and is_default`;
      return row!.id;
    },

    async ownsStore(accountId, storeId) {
      return (await sql`select 1 from stores where id = ${storeId} and account_id = ${accountId}`).length > 0;
    },

    async listOffers(accountId, storeId, variantIds) {
      const only = variantIds === undefined ? sql`` : sql`and v.id in (select json_array_elements_text(${JSON.stringify(variantIds)}::text::json))`;
      const rows = await sql<
        {
          product_id: string;
          variant_id: string;
          name: string;
          description: string;
          category: string | null;
          variant_name: string;
          photo_id: string | null;
          price: string;
          discount_percent: number;
          discount_ends_at: Date | null;
          left: number | null;
        }[]
      >`
        select p.id as product_id, v.id as variant_id, p.name, p.description, p.category, v.name as variant_name, ph.id as photo_id,
          coalesce(sv.price, v.price) as price, p.discount_percent, p.discount_ends_at,
          greatest(sv.stock - coalesce(h.quantity, 0), 0) * (case when sv.stock is null then null else 1 end) as left
        from products p
        join product_variants v on v.product_id = p.id and v.archived_at is null
        left join store_variants sv on sv.variant_id = v.id and sv.store_id = ${storeId}
        left join product_photos ph on ph.product_id = p.id
        left join (${heldStock(sql, storeId)}) h on h.variant_id = v.id
        where p.account_id = ${accountId} and p.archived_at is null and coalesce(sv.available, true) ${only}
        order by p.created_at, p.id, v.position
      `;
      return rows.map((r) => ({
        productId: r.product_id,
        variantId: r.variant_id,
        name: r.name,
        description: r.description,
        category: r.category,
        variantName: r.variant_name,
        photoId: r.photo_id,
        price: BigInt(r.price),
        discountPercent: r.discount_percent,
        discountEndsAt: r.discount_ends_at,
        left: r.left,
      }));
    },
  };
}
