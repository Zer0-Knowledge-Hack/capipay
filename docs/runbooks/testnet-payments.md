# Runbook: real payments on Stellar testnet

How a maintainer sets up CapiPay's testnet receiving account and proves the payment flow with real transactions (sprint 1, T4). Testnet only: no real money.

## Rules

- Secrets (`S...`) are written only to files **outside** the repository, with mode `0600`. The scripts refuse a path inside it. Never paste a secret into an issue, PR or chat. The one exception is `PAYOUT_SECRET` in the git-ignored `.dev.vars`.
- To detect payments the Worker only needs the receiving account's **public** key (`RECEIVING_ACCOUNT`). To forward them it also needs its secret, `PAYOUT_SECRET`, which only the payout sender reads.
- Record every transaction hash as evidence. Never write down a hash or result you did not see.

## 1. Create the receiving account

```bash
mkdir -p ~/.capipay && chmod 700 ~/.capipay
cd apps/api
bun run testnet create-account --secret-file ~/.capipay/receiving.secret
```

This funds a new account with Friendbot and adds a trustline to Circle's testnet USDC (`GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`), so only real USDC can arrive as USDC. Put the printed `G...` key in `.dev.vars` as `RECEIVING_ACCOUNT` (and, once deployed, in the Worker's vars).

## 2. Create a payer and get test USDC

```bash
bun run testnet create-account --secret-file ~/.capipay/payer.secret
```

Then get testnet USDC for the payer's `G...` key at [faucet.circle.com](https://faucet.circle.com) (network: Stellar testnet). Swapping Friendbot XLM for USDC on the testnet DEX also works while it has offers.

## 3. Run the API and the watcher

```bash
docker compose -f apps/api/compose.yaml up -d --wait
DATABASE_URL=postgres://capipay:capipay@127.0.0.1:54329/capipay bun run migrate
bun run dev -- --test-scheduled
curl "localhost:8787/__scheduled?cron=*+*+*+*+*"   # starts the watcher's alarm loop
```

**Applying migration `0008` to a database that already takes payments:** stop the old Worker first, then migrate, then start the new one. A payment the old Worker records after the migration is missing from the ledger, so a session it completes gets no payout. The watcher continues from its cursor, so payments made in between are not lost. Afterwards, run the last query of section 5: it must not list any session paid after the migration.

Create a merchant, a payout address and a Payment Link as in the README, then open the link to get a session and its memo.

## 4. Pay and check

A wallet shows a warning that it cannot scan the transaction (Varial, formerly Freighter, uses Blockaid, which only runs on mainnet). Check that the asset is USDC: some wallets preselect XLM.

| Case | Command | Expected |
|---|---|---|
| Exact payment | `bun run testnet pay --secret-file ~/.capipay/payer.secret --to $RECEIVING --amount 4.50 --memo $MEMO` | Session `paid` within two ticks (~10 s) |
| Muxed address | `--to` with `instructions.muxed_destination` (`M...`) of the public session, and no `--memo` | Same as the exact payment |
| Short, then top-up | `--amount 2.00`, then `--amount 2.50` with the same memo | `partially_paid`, then `paid` |
| No one pays | Wait past `expires_at` | `expired` within one tick of a newer ledger |
| Late payment | Pay an expired session's memo within 24 hours of `expires_at` | `late_payment`, then `paid` if the total covers it |
| Too late payment | Pay the memo more than 24 hours after `expires_at` | Stays `late_payment`: no payout, the money is held for the buyer |
| Unknown memo | `--memo 1` | Payment stored as unallocated, `unknown_reference` |
| Dust | `--amount 0.05` without a memo | Unallocated, `dust` |
| Payout over the merchant's trustline limit | Set the payout wallet's USDC trustline limit below the net amount (a wallet or Stellar Lab, `change_trust`), pay, then raise the limit | No transaction is signed and `last_error` says the limit is too low; the payout is sent after the limit is raised |
| Payout to an unauthorized trustline | Not reproducible with Circle's testnet USDC, which only its issuer can revoke; covered by `test/stellar-payouts.test.ts` | No transaction is signed and `last_error` says the destination is not authorized |

After each case, save the transaction hash and `GET /v1/checkout_sessions/:id/events` (the timeline) as evidence in the T4 PR. Unallocated payments: `select network, operation_id, unallocated_reason from payments where session_id is null`.

## 5. Check the payout

1. The merchant's payout address needs a trustline to testnet USDC. `bun run testnet create-account` makes one that has it.
2. Set `PAYOUT_SECRET` in `.dev.vars` to the receiving account's secret, restart the API and call the scheduled URL of step 3 again.
3. Pay a session its exact amount. Within about 30 seconds the merchant receives it minus 1%.

| Case | How | Expected |
|---|---|---|
| Payout | Pay 4.50 | The merchant receives 4.455, and the payout is `confirmed` |
| No trustline | Use a payout address without one | The payout stays `pending` with a "no trustline" error, and is sent after the trustline is added |
| No XLM for the fee | Not covered on testnet yet | Every payout stays `pending` without using an attempt, and the log repeats "not hold enough XLM" at least once a minute. They are sent within about a minute after the receiving account gets XLM |
| Sender off | Leave `PAYOUT_SECRET` empty | The session is `paid` and the payout waits as `pending` |

The merchant reads its own payouts, newest first, with its API key:

```bash
curl "localhost:8787/v1/payouts?limit=20" -H "authorization: Bearer $API_KEY"
curl localhost:8787/v1/payouts/$PAYOUT_ID -H "authorization: Bearer $API_KEY"
```

While `has_more` is true, ask for the next page with `starting_after` and the last ID received. `limit` goes up to 100 (**Proposed**). `waiting` says why a payout has not arrived. A problem of CapiPay is shown only as `retrying`; its real error is in `last_error`:

```sql
select p.id, p.net, p.status, p.attempts, p.last_error, a.transaction_hash, a.outcome
from payouts p left join payout_attempts a on a.payout_id = p.id order by p.created_at desc;

-- What CapiPay holds and owes. Each network and asset adds up to zero.
select t.network, t.asset, e.account, sum(e.amount) from ledger_entries e
join ledger_transactions t on t.id = e.transaction_id group by 1, 2, 3 order by 1, 2, 3;

-- Paid sessions that could not be settled, with the reason. Each one needs a manual review: the merchant is not paid.
select f.session_id, f.reason, f.created_at, s.account_id, s.amount, s.paid_total
from settlement_failures f join checkout_sessions s on s.id = f.session_id order by f.created_at;

-- Every paid session without a payout: those above, and those completed before the ledger or by a Worker without it.
select s.id, s.amount, s.paid_total from checkout_sessions s
where s.status = 'paid' and not exists (select 1 from payouts p where p.session_id = s.id);
```
