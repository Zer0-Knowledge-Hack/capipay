# Runbook: settle a paid session by hand

A paid session whose payments are not all in the ledger gets no payout. It is stored in `settlement_failures` with the reason, and it waits for a person. This is how a maintainer finds, checks and settles one.

## Rules

- Never write SQL on the ledger by hand. The script is the only way in.
- Settling creates a payout, and the payout sender pays it like any other. If the merchant was already paid some other way, do not settle the session: they would be paid twice.
- Never paste a database URL into an issue, PR or chat.

## 1. Find the sessions

```sql
select f.session_id, f.reason, f.created_at, s.account_id, s.amount, s.paid_total
from settlement_failures f join checkout_sessions s on s.id = f.session_id
where not exists (select 1 from payouts p where p.session_id = f.session_id)
order by f.created_at;
```

Amounts are in units of 7 decimals: `100000000` is 10.00 USDC. A settled session keeps its row in `settlement_failures`, as history, and leaves this list.

## 2. Check one

```bash
cd apps/api
DATABASE_URL=postgres://... bun run settle-session cs_...
```

This writes nothing. It prints the receipts the ledger is missing and the payout it would create. Before you go on:

- Look up each payment of the session on the network by its hash, and check its amount and memo: `select id, transaction_hash, amount, reference_value, settled_at from payments where session_id = 'cs_...'`.
- Check that the merchant was not paid for this session some other way.

## 3. Settle it

```bash
DATABASE_URL=postgres://... bun run settle-session cs_... --write
```

Everything is written in one transaction, or nothing is. Running it again is safe: it is refused once the session has a payout. Then run the query of step 1 again: the session is no longer listed.

## When it refuses

| Message | What it means |
|---|---|
| `already has a payout` | It was settled. Nothing to do |
| `is ..., not paid` | The buyer still owes part of it, or it was refunded |
| `is not marked for review` | It was paid before the ledger existed, or by a Worker without it. The script does not settle these: ask the founder |
| `was not settled: ... it holds X of Y` | A payment is missing from the `payments` table too. Look for it in the receiving account on the network, and do not settle the session until it is explained |
