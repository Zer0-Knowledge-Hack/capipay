-- One attempt to pay: a unique memo, an amount and an expiry. Every status change is an event.

create table checkout_sessions (
  id text primary key,
  account_id text not null references accounts (id),
  store_id text references stores (id),
  payment_link_id text references payment_links (id),
  amount bigint not null check (amount >= 1000000),
  -- MEMO_ID: 63 random bits, never zero. Unique, so a collision fails the insert and is retried.
  memo bigint not null unique check (memo > 0),
  status text not null check (status in (
    'created', 'pending', 'partially_paid', 'paid', 'expired', 'late_payment', 'refunded', 'partially_refunded'
  )),
  paid_total bigint not null default 0 check (paid_total >= 0),
  overpaid_amount bigint not null default 0 check (overpaid_amount >= 0),
  expires_at timestamptz not null,
  idempotency_key text,
  idempotency_fingerprint text,
  created_at timestamptz not null,
  updated_at timestamptz not null default clock_timestamp(),
  check (expires_at > created_at),
  check ((idempotency_key is null) = (idempotency_fingerprint is null))
);

create unique index checkout_sessions_idempotency_key_idx
  on checkout_sessions (account_id, idempotency_key) where idempotency_key is not null;

-- For the watcher's expiry sweep (T4).
create index checkout_sessions_open_expires_at_idx
  on checkout_sessions (expires_at) where status in ('created', 'pending', 'partially_paid');

create table session_events (
  id bigint generated always as identity primary key,
  session_id text not null references checkout_sessions (id),
  from_status text,
  to_status text not null,
  created_at timestamptz not null default clock_timestamp()
);

create index session_events_session_id_idx on session_events (session_id, id);
