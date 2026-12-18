# Backend sprint 1: core payment flow on testnet

## Objective

Build week 1 of the sprint plan ([product definition, section 11](../../docs/product-definition.md#11-sprint-plan-30-days-testnet)): accounts, stores, Payment Links, Checkout Sessions, memo matching, the payment watcher and the session state machine.

**Outcome:** a Checkout Session moves to `paid`, `partially_paid` or `expired` on its own, driven by real USDC payments on Stellar testnet.

## Problem and why

The product, architecture and brand are defined, but there is no backend. Every later week (ledger and payouts, dashboard, Kalea) builds on the session lifecycle and the watcher, so they come first.

## Scope

**In**

- Bun workspace at the root with two packages:
  - `packages/domain`: pure TypeScript. Money, memos, the session state machine, reconciliation rules and ports. No Cloudflare, Hono, Postgres or Stellar SDK imports.
  - `apps/api`: the Cloudflare Worker. Hono HTTP API, Postgres adapter (Neon through Hyperdrive), Horizon adapter, the watcher Durable Object, composition root.
- Accounts with hashed API keys (testnet bootstrap, no signup UI, no KYC).
- Stores, Payment Links, Checkout Sessions (created by the API or by a buyer opening a link).
- Payment instructions per session: receiving address, amount, memo and a SEP-7 `web+stellar:pay` URI.
- One watcher Durable Object: polls Horizon by cursor every ~5 s, reconciles payments by memo, sweeps expired sessions.
- Timeline: every state transition writes a timestamped `session_event`. Week 2 delivers them as webhooks.
- Unallocated funds recorded (unknown memo, dust, wrong asset), not yet claimable.
- CI: typecheck, tests and Gitleaks on every PR.

**Out (later weeks)**

- Ledger, fees, auto-forwarding, refunds and claims, signed webhooks (week 2).
- Payout wallet verification (challenge signing, trustline check, 2FA). Week 1 only stores the address and checks its format.
- Dashboard, push notifications, CSV export, KYC limits (week 3). Kalea (week 4).
- Stellar RPC adapter (the port allows it; Horizon goes first).
- Mainnet. Muxed accounts. Soroban (SAC) transfers into the receiving account.

## Design

### Money and memos

- Amounts are `bigint` in USDC's smallest unit (7 decimals): `0.50 USDC = 5000000n`. Stored as Postgres `bigint`, sent over the API as decimal strings (`"18.00"`). Never a float.
- Minimum amount 0.10 USDC (`1000000n`), per pricing.
- Each session gets a unique `MEMO_ID` (random `uint64`, unique index in Postgres). Numeric memos are the most widely supported by exchanges and wallets and are easy to type by hand.

### Receiving account

One CapiPay receiving account on testnet, with a trustline to testnet USDC (Circle). Week 1 only needs its **public** key (`RECEIVING_ACCOUNT`), no secret. The trustline means only real USDC from Circle's issuer can arrive as USDC.

### Session state machine (`packages/domain`)

```
created → pending → paid
             ├→ partially_paid → paid (top-up with the same memo)
             └→ expired → late_payment → paid
```

`refunded` and `partially_refunded` exist in the type but no transition reaches them until week 2. All changes go through `canTransition(from, to)`. No API handler or adapter sets a status directly.

`created` when the session is made; `pending` once the payment instructions are served (the buyer opened the checkout, or the API caller asked for them). API-created sessions that already return the instructions go straight to `pending`.

### Reconciliation rules (week 1 part of the exception rules)

The [exception rules](../../docs/product-definition.md#5-exception-rules) are still **Proposed**. Week 1 implements only what moves a session's state and records funds. Anything that moves money waits for week 2.

| Incoming payment | Week 1 behavior |
|---|---|
| USDC, known memo, total = amount, before expiry | `paid` |
| USDC, known memo, total < amount, before expiry | `partially_paid`. Later payments with the same memo add up |
| USDC, known memo, total > amount | `paid`. The excess is recorded as `overpaid_amount` |
| Second payment on a `paid` session | Duplicate: recorded as excess (overpayment) |
| USDC, known memo, after expiry | `late_payment`, then `paid` if it covers the amount (accepted by default) |
| USDC, unknown or missing memo | Unallocated, reason `unknown_memo` |
| USDC under 0.10 with no session match | Unallocated, reason `dust` |
| Any non-USDC asset (e.g. XLM) | Unallocated, reason `wrong_asset` |
| Failed transaction | Ignored |

Each on-chain operation is processed exactly once: the Horizon operation ID has a unique constraint, so a replayed tick is a no-op.

### Watcher

- One Durable Object (`PaymentWatcher`) with an alarm every ~5 s. The cursor lives in the DO's SQLite storage, so Neon can scale to zero.
- Each tick: `GET /accounts/{RECEIVING_ACCOUNT}/payments?cursor=…&order=asc&limit=200&join=transactions` (the join brings the memo). It handles `payment` and the two path-payment types, checks `transaction_successful`, reconciles, and advances the cursor only after the batch is committed.
- The same tick expires `created`/`pending`/`partially_paid` sessions past `expires_at`.
- The Horizon calls sit behind a `PaymentSource` port, so a Stellar RPC adapter can replace it (Horizon will be deprecated).

### HTTP API (Hono, `/v1`)

| Method and path | Auth | Purpose |
|---|---|---|
| `POST /v1/accounts` | Admin token (testnet bootstrap) | Create an account and return its API key once |
| `PUT /v1/account/payout_address` | API key | Set the payout address (StrKey format check only) |
| `POST/GET /v1/stores` | API key | Create and list stores |
| `POST/GET /v1/payment_links`, `GET /v1/payment_links/:id`, `POST /v1/payment_links/:id/deactivate` | API key | Manage links. Activating needs a payout address (decided rule) |
| `POST /v1/checkout_sessions`, `GET /v1/checkout_sessions/:id`, `GET /v1/checkout_sessions/:id/events` | API key | API-created sessions and their timeline |
| `POST /v1/public/payment_links/:id/sessions` | Public, rate-limited | A buyer opens a link: creates a session, returns instructions |
| `GET /v1/public/checkout_sessions/:id` | Public | Buyer polls status (no merchant data) |

IDs are prefixed: `acct_`, `store_`, `plink_`, `cs_`, `pay_`. API keys are stored as SHA-256 hashes and shown once. The session TTL defaults to 10 min and must be between 5 min and 24 h.

### Data (Postgres)

`accounts`, `api_keys`, `stores`, `payment_links`, `checkout_sessions` (unique `memo`), `payments` (unique `horizon_operation_id`, nullable `session_id`, `unallocated_reason`), `session_events`. Migrations are plain SQL files, applied by a small script. Local development uses Postgres in Docker. Neon and Hyperdrive are used only in the deployed Worker.

### Stack and versions

Bun (local package manager), TypeScript, Hono 5, `postgres` (postgres.js, Hyperdrive-compatible), Wrangler 4, Vitest with `@cloudflare/vitest-pool-workers` for the Worker and the Durable Object. Exact versions are pinned in the lockfile when T1 lands.

## Constraints

- Org conventions: English only; Conventional Commits; no AI attribution or Co-Authored-By trailers; every change through a PR to `main`; never commit secrets (Stellar `S…` seeds, tokens, `.env`, `.dev.vars`); every env var documented in `.dev.vars.example`.
- Hexagonal: `packages/domain` imports no framework, SDK or driver. Adapters implement its ports. Wiring happens in `apps/api/src/composition.ts`.
- Tests first for every behavior with a deterministic expected result (red step noted in the PR).
- Testnet only. Never fabricate transaction hashes or check results.

## Delivery strategy

`chained-prs`: about 400 changed lines per PR (lockfiles excluded), each one reviewable alone.

## Tasks

| ID | Task | PR | Status |
|---|---|---|---|
| T0 | This spec, reviewed and approved by the founder | `docs/backend-sprint-1-plan` | In review |
| T1 | Bun workspace, `packages/domain`: money, memo, state machine, reconciliation rules, ports, unit tests. CI workflow (typecheck, test, Gitleaks) | `feat/domain-core` | Todo |
| T2 | `apps/api` scaffold: Wrangler config, Hono app, Postgres migrations and adapter, API key auth, accounts, payout address, stores | `feat/api-accounts-stores` | Todo |
| T3 | Payment Links and Checkout Sessions: endpoints, payment instructions, SEP-7 URI, public endpoints, events timeline | `feat/api-links-sessions` | Todo |
| T4 | Watcher DO, Horizon adapter, reconciliation wiring, expiry sweep. Testnet run with real payments | `feat/payment-watcher` | Todo |

## Acceptance criteria

- [ ] `bun run typecheck` and `bun run test` pass in CI on every PR. Gitleaks runs on every PR.
- [ ] `packages/domain` has no imports from Hono, Cloudflare, `postgres` or the Stellar SDK.
- [ ] Every status change goes through `canTransition`, and an invalid transition is rejected by a test.
- [ ] Amounts are `bigint` end to end. The API accepts and returns decimal strings, and rejects amounts below 0.10 USDC or with more than 7 decimals.
- [ ] A merchant can create an account (admin token), a store and a Payment Link, and the link refuses activation without a payout address.
- [ ] Opening a link creates a session with a unique memo, an expiry between 5 min and 24 h, and a valid SEP-7 URI.
- [ ] On testnet, a real USDC payment with the session memo moves the session to `paid` within ~10 s. Evidence: tx hash plus the session's event timeline.
- [ ] On testnet, a short payment leads to `partially_paid`, and a top-up with the same memo leads to `paid`.
- [ ] A session nobody pays becomes `expired` within one tick of `expires_at`. A later payment produces `late_payment`.
- [ ] Payments with an unknown memo, under 0.10 USDC, or in XLM are recorded as unallocated with the right reason.
- [ ] Processing the same Horizon page twice changes nothing (idempotency test).
- [ ] README updated: how to run the API locally (Docker Postgres, `wrangler dev`) and the env vars it needs.

## Decisions

Agreed while writing this spec. They still need the founder's approval in review.

| # | Decision | Status |
|---|---|---|
| 1 | Week 1 follows the **Proposed** exception rules for state only, as in the reconciliation table. Nothing moves money before week 2 | Agreed |
| 2 | `MEMO_ID` (random `uint64`) memos | Agreed |
| 3 | `created` when the session is made, `pending` once the payment instructions are served | Agreed |
| 4 | Hono as the HTTP framework (Proposed in the product definition) | To confirm |
| 5 | Horizon first, behind the `PaymentSource` port, until an RPC provider is chosen | To confirm |

## Progress

- Branch `docs/backend-sprint-1-plan` created from `main` (`a787f92`).

## Next step

Founder reviews this spec and confirms decisions 4 and 5. T1 starts once it is approved.
