-- Double-entry ledger and the payouts it creates.

-- What CapiPay owes a merchant for one paid session, on the network and asset it was paid with.
create table payouts (
  id text primary key,
  session_id text not null references checkout_sessions (id),
  account_id text not null references accounts (id),
  network text not null,
  asset text not null,
  gross bigint not null check (gross > 0),
  fee bigint not null check (fee >= 0),
  net bigint not null check (net > 0),
  -- pending: to be sent. submitted: an attempt is open. confirmed: the merchant has it.
  status text not null default 'pending' check (status in ('pending', 'submitted', 'confirmed')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default clock_timestamp(),
  last_error text,
  created_at timestamptz not null default clock_timestamp(),
  confirmed_at timestamptz,
  check (gross = fee + net),
  check ((status = 'confirmed') = (confirmed_at is not null)),
  -- A session is never settled twice.
  unique (session_id, network, asset)
);

create index payouts_due_idx on payouts (network, next_attempt_at) where status = 'pending';

-- Every transaction signed for a payout. It is stored before it is sent.
create table payout_attempts (
  transaction_hash text primary key,
  payout_id text not null references payouts (id),
  network text not null,
  address text not null,
  envelope text not null,
  -- The network never accepts it after this time.
  valid_until timestamptz not null,
  -- Null while its result is unknown.
  outcome text check (outcome in ('confirmed', 'failed', 'expired')),
  error text,
  created_at timestamptz not null default clock_timestamp()
);

create index payout_attempts_payout_id_idx on payout_attempts (payout_id);
-- One open attempt per network, so two senders can never pay at the same time.
create unique index payout_attempts_open_idx on payout_attempts (network) where outcome is null;

create table ledger_transactions (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('receipt', 'settlement', 'payout')),
  network text not null,
  asset text not null,
  payment_id text references payments (id),
  payout_id text references payouts (id),
  created_at timestamptz not null default clock_timestamp(),
  -- Each payment, settlement and payout is recorded once.
  unique (kind, payment_id),
  unique (kind, payout_id)
);

create table ledger_entries (
  id bigint generated always as identity primary key,
  transaction_id bigint not null references ledger_transactions (id),
  account text not null check (account in ('custody', 'session_held', 'merchant_payable', 'fees', 'unallocated')),
  -- The session for session_held, the merchant account for merchant_payable.
  owner_id text,
  -- Debits are positive, credits negative.
  amount bigint not null check (amount <> 0)
);

create index ledger_entries_transaction_id_idx on ledger_entries (transaction_id);
create index ledger_entries_account_owner_idx on ledger_entries (account, owner_id);

-- Payments received before the ledger existed. Sessions already paid by then get no payout.
insert into ledger_transactions (kind, network, asset, payment_id, created_at)
select 'receipt', network, asset, id, created_at from payments order by created_at, id;

insert into ledger_entries (transaction_id, account, owner_id, amount)
select t.id, 'custody', null, p.amount from ledger_transactions t join payments p on p.id = t.payment_id
union all
select t.id, case when p.session_id is null then 'unallocated' else 'session_held' end, p.session_id, -p.amount
from ledger_transactions t join payments p on p.id = t.payment_id;

create function ledger_check_balance() returns trigger language plpgsql as $$
begin
  if (select sum(amount) from ledger_entries where transaction_id = new.transaction_id) <> 0 then
    raise exception 'ledger transaction % does not balance', new.transaction_id;
  end if;
  return null;
end $$;

-- Checked at commit, once every entry of the transaction is written.
create constraint trigger ledger_entries_balance after insert on ledger_entries
  deferrable initially deferred for each row execute function ledger_check_balance();

create function ledger_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'the ledger is append-only';
end $$;

create trigger ledger_entries_append_only before update or delete on ledger_entries
  for each row execute function ledger_append_only();
create trigger ledger_transactions_append_only before update or delete on ledger_transactions
  for each row execute function ledger_append_only();
