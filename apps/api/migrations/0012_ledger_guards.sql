-- Follow-ups to the ledger (0008).

-- Row triggers do not fire on TRUNCATE.
create trigger ledger_entries_no_truncate before truncate on ledger_entries
  for each statement execute function ledger_append_only();
create trigger ledger_transactions_no_truncate before truncate on ledger_transactions
  for each statement execute function ledger_append_only();

-- The balance check runs on entries, so it never sees a transaction that has none.
create function ledger_check_has_entries() returns trigger language plpgsql as $$
begin
  if not exists (select 1 from ledger_entries where transaction_id = new.id) then
    raise exception 'ledger transaction % has no entries', new.id;
  end if;
  return null;
end $$;

-- Checked at commit, once every entry of the transaction is written.
create constraint trigger ledger_transactions_has_entries after insert on ledger_transactions
  deferrable initially deferred for each row execute function ledger_check_has_entries();

-- The last transaction that reached a ledger, read before every payout is signed.
create index payout_attempts_landed_idx on payout_attempts (network, created_at desc)
  where outcome in ('confirmed', 'failed');
