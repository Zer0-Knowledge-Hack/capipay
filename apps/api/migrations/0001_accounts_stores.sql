-- Merchants, their API keys and their stores.

create table accounts (
  id text primary key,
  name text not null,
  payout_address text,
  payout_memo_type text check (payout_memo_type in ('id', 'text')),
  payout_memo text,
  created_at timestamptz not null default clock_timestamp(),
  -- A memo has both a type and a value, and only comes with an address.
  check ((payout_memo_type is null) = (payout_memo is null)),
  check (payout_memo is null or payout_address is not null)
);

-- Only the SHA-256 of a key is stored. Lookups go by hash.
create table api_keys (
  id text primary key,
  account_id text not null references accounts (id),
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default clock_timestamp(),
  revoked_at timestamptz
);

create index api_keys_account_id_idx on api_keys (account_id);

create table stores (
  id text primary key,
  account_id text not null references accounts (id),
  name text not null,
  created_at timestamptz not null default clock_timestamp()
);

create index stores_account_id_created_at_idx on stores (account_id, created_at);
