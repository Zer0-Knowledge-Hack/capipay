-- Sending the deliveries of 0010. A row is the source of truth: the queue only carries its ID.
alter table webhook_deliveries
  add column status text not null default 'pending' check (status in ('pending', 'delivered', 'failed')),
  add column attempts integer not null default 0,
  add column next_attempt_at timestamptz not null default clock_timestamp(),
  -- On the queue until this time. Past it, the message counts as lost and the delivery is queued again.
  add column queued_until timestamptz,
  -- Being sent until this time, so a repeated message does not send it at the same time.
  add column claimed_until timestamptz;

create index webhook_deliveries_pending_idx on webhook_deliveries (next_attempt_at) where status = 'pending';

-- What each attempt got back. `response_status` is null when no answer arrived, and `error` says why.
create table webhook_delivery_attempts (
  id bigint generated always as identity primary key,
  delivery_id text not null references webhook_deliveries (id) on delete cascade,
  attempted_at timestamptz not null default clock_timestamp(),
  response_status integer,
  error text check (error in ('timeout', 'connection_failed', 'invalid_url')),
  duration_ms integer not null
);

create index webhook_delivery_attempts_delivery_idx on webhook_delivery_attempts (delivery_id);
