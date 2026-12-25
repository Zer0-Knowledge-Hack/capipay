-- Paid sessions that could not be settled. The merchant has no payout, so each one needs a manual review.
create table settlement_failures (
  session_id text primary key references checkout_sessions (id),
  reason text not null,
  created_at timestamptz not null default clock_timestamp()
);
