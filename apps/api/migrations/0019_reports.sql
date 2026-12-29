create index checkout_sessions_account_created_at_idx on checkout_sessions (account_id, created_at desc, id desc);

-- A franchise keeps its own account and its own money. Its brand only sees totals, and either of them can end it.
create table brand_links (
  account_id text primary key references accounts (id),
  brand_account_id text not null references accounts (id),
  created_at timestamptz not null default clock_timestamp(),
  check (account_id <> brand_account_id)
);
create index brand_links_brand_idx on brand_links (brand_account_id);

create table brand_invitations (
  token_hash text primary key,
  brand_account_id text not null references accounts (id),
  expires_at timestamptz not null,
  -- Works once. The one that used it can repeat its request while the link stands.
  used_by text references accounts (id)
);
