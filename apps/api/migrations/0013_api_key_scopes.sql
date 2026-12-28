-- What each API key may do, and a name to tell them apart. `revoked_at` exists since 0001.
-- The defaults are for the keys that already exist, and for a Worker older than this migration.
alter table api_keys
  add column name text not null default 'Initial key',
  -- owner: everything. payments: taking payments, but not where the money goes, the keys or the webhooks.
  add column scope text not null default 'owner' check (scope in ('owner', 'payments'));
