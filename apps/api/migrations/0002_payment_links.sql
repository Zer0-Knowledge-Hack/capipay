-- Persistent, reusable payment links. Opening one creates a checkout session.

create table payment_links (
  id text primary key,
  account_id text not null references accounts (id),
  store_id text references stores (id),
  name text not null,
  -- USDC in 7-decimal units, at least 0.10.
  amount bigint not null check (amount >= 1000000),
  session_ttl_seconds integer not null check (session_ttl_seconds between 300 and 86400),
  active boolean not null default true,
  created_at timestamptz not null default clock_timestamp(),
  deactivated_at timestamptz,
  check (active = (deactivated_at is null))
);

create index payment_links_account_id_created_at_idx on payment_links (account_id, created_at desc);
