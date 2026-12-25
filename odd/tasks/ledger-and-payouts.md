# Ledger and automatic payouts

**Objective:** when a session is paid, record who the money belongs to and forward the net amount to the merchant, exactly once.
**Branch:** local `feat/ledger-and-payouts`, on top of #30 · **Delivery:** `ask-on-risk`, chained PRs (needs an issue first).
**Tests:** `bun run typecheck`, `bun run test` with `TEST_DATABASE_URL` (see `apps/api/compose.yaml`).

## Specs

Month 1 of the [roadmap](../../docs/product-definition.md#11-roadmap-3-months). Requested by the founder on 2026-12-24: "start with the ledger and the automatic forwarding to the merchant, locally".

- **S1. Double entry.** Every movement is a ledger transaction whose entries add up to zero, per network and asset. The database rejects an unbalanced one, and entries are never changed or deleted. Debits are positive.
- **S2. Accounts.** `custody` (what CapiPay holds on chain), `session_held` (paid into a session, not settled yet), `merchant_payable`, `fees` and `unallocated`.
- **S3. Settlement.** When a session becomes `paid`, its amount leaves `session_held`: 1% to `fees`, the rest to `merchant_payable` (1% is **Decided**). Whatever was paid above the amount stays in `session_held`: refunds are a later task.
- **S4. Exactly one payout.** Settling creates one payout per session, network and asset, in the same database transaction as the payment.
- **S5. Never paid twice.** A signed transaction is stored before it is sent, with a deadline. While its result is unknown, only that same transaction is sent again. A new one is built only after the network shows it failed, or its deadline passed in network time and it is not there. One attempt at a time per network.
- **S6. Failures wait and retry.** No destination, no trustline or too little balance keeps the payout pending with its error and a growing delay, up to one hour. Nothing is lost or skipped.
- **S7. The key is isolated.** Only the payout sender reads `PAYOUT_SECRET`. Without it, payments are still detected and payouts wait. It is never logged.

### Proposed rules used here (founder to confirm)

- The fee rounds down to the 7-decimal unit, in the merchant's favor.
- Overpaid amounts stay held, including those under 0.10 USDC. The product definition proposes giving small ones to the merchant.
- A late payment that completes a session is settled like any other (section 5, "accepted by default").

Out of scope: volume tiers, refunds and claims, webhooks, payout endpoints, network fees in the ledger, several payouts in one transaction, verified payout addresses and cooldown, mainnet keys.

## Tasks

| ID | Task | Specs | Route | Status |
| --- | --- | --- | --- | --- |
| T1 | Ledger rules in the domain | S1, S2, S3 | inline | Pending |
| T2 | Ledger and payouts in Postgres (migration 0008) | S1 to S4 | inline | Pending |
| T3 | Payout engine: attempts, retries, storage | S4, S5, S6 | inline | Pending |
| T4 | Stellar payouts and the sender Durable Object | S5, S7 | inline | Pending |

## Log

- **L1 (2026-12-24).** The founder asked for this work while the team reviews #27 to #30. Local only.
