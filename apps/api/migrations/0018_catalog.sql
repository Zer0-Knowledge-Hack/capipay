create table products (
  id text primary key,
  account_id text not null references accounts (id),
  name text not null,
  description text not null default '',
  category text,
  discount_percent integer not null default 0 check (discount_percent between 0 and 90),
  -- Null: the discount has no end.
  discount_ends_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  archived_at timestamptz
);
create index products_account_id_idx on products (account_id, created_at) where archived_at is null;

-- What is really sold: every product has at least one. The price is the general one, in 7-decimal units.
create table product_variants (
  id text primary key,
  product_id text not null references products (id),
  name text not null default '',
  price bigint not null check (price > 0),
  position integer not null,
  archived_at timestamptz
);
create index product_variants_product_id_idx on product_variants (product_id) where archived_at is null;

-- What one store changes. Without a row it sells the variant at the general price and does not count its stock.
create table store_variants (
  store_id text not null references stores (id),
  variant_id text not null references product_variants (id),
  price bigint check (price > 0),
  stock integer check (stock >= 0),
  available boolean not null default true,
  primary key (store_id, variant_id)
);

-- A new photo is a new row with another ID, so browsers can keep each one forever.
create table product_photos (
  id text primary key,
  product_id text not null unique references products (id),
  content_type text not null,
  data bytea not null
);

alter table stores add column shop_enabled boolean not null default false;

-- What was sold, as it was at that moment: [{product_id, variant_id, name, variant_name, unit_price, quantity}].
-- Null for a sale of an amount alone.
alter table checkout_sessions add column items jsonb;
create index checkout_sessions_open_carts_idx on checkout_sessions (store_id)
  where items is not null and status in ('created', 'pending', 'partially_paid');

-- An open cart holds its stock just by being open. Paying it takes the stock for good.
create function take_stock() returns trigger language plpgsql as $$
begin
  perform 1 from store_variants
  where store_id = new.store_id and variant_id in (select i ->> 'variant_id' from jsonb_array_elements(new.items) i)
  order by variant_id for update;
  update store_variants sv set stock = greatest(sv.stock - (i ->> 'quantity')::integer, 0)
  from jsonb_array_elements(new.items) i
  where sv.store_id = new.store_id and sv.variant_id = i ->> 'variant_id' and sv.stock is not null;
  return null;
end $$;

create trigger checkout_sessions_take_stock after update of status on checkout_sessions
for each row when (new.status = 'paid' and old.status <> 'paid' and new.items is not null)
execute function take_stock();
