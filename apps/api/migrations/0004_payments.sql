-- Every incoming operation the watcher read, once. Matched ones point to their session;
-- the rest are unallocated funds with a reason (claimable from week 2).

create table payments (
  id text primary key,
  horizon_operation_id text not null unique,
  transaction_hash text not null,
  session_id text references checkout_sessions (id),
  -- Null asset code and issuer: native XLM.
  asset_code text,
  asset_issuer text,
  amount bigint not null check (amount > 0),
  memo_type text check (memo_type in ('id', 'text', 'hash', 'return')),
  memo text,
  ledger_closed_at timestamptz not null,
  unallocated_reason text check (unallocated_reason in ('unknown_memo', 'dust', 'wrong_asset')),
  created_at timestamptz not null default clock_timestamp(),
  check ((session_id is null) = (unallocated_reason is not null)),
  check ((asset_code is null) = (asset_issuer is null))
);

create index payments_session_id_idx on payments (session_id) where session_id is not null;
create index payments_unallocated_idx on payments (created_at) where session_id is null;
