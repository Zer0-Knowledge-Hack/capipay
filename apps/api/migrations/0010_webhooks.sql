-- Where a merchant is told about its sessions, and what is waiting to be sent there.
create table webhook_endpoints (
  id text primary key,
  account_id text not null references accounts (id),
  url text not null,
  -- Every delivery is signed with it. The API returns it only once.
  secret text not null,
  created_at timestamptz not null default clock_timestamp()
);

create index webhook_endpoints_account_idx on webhook_endpoints (account_id);

-- One per status change and endpoint. Every row is pending: sending, and its state, come later.
create table webhook_deliveries (
  id text primary key,
  endpoint_id text not null references webhook_endpoints (id) on delete cascade,
  session_event_id bigint not null references session_events (id),
  -- The exact body to sign and send.
  payload text not null,
  created_at timestamptz not null default clock_timestamp(),
  unique (endpoint_id, session_event_id)
);
