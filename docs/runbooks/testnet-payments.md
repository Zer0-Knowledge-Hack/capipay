# Runbook: real payments on Stellar testnet

How a maintainer sets up CapiPay's testnet receiving account and proves the payment flow with real transactions (sprint 1, T4). Testnet only: no real money.

## Rules

- Secrets (`S...`) are written only to files **outside** the repository, with mode `0600`. The scripts refuse a path inside it. Never paste a secret into an issue, PR, chat or `.dev.vars`.
- The Worker only ever gets the receiving account's **public** key (`RECEIVING_ACCOUNT`).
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

Then get testnet USDC for the payer's `G...` key at [faucet.circle.com](https://faucet.circle.com) (network: Stellar testnet).

## 3. Run the API and the watcher

```bash
docker compose -f apps/api/compose.yaml up -d --wait
DATABASE_URL=postgres://capipay:capipay@127.0.0.1:54329/capipay bun run migrate
bun run dev -- --test-scheduled
curl "localhost:8787/__scheduled?cron=*+*+*+*+*"   # starts the watcher's alarm loop
```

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
