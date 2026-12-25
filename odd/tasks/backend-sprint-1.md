# Backend sprint 1: core payment flow on testnet

## Objective

Build week 1 of the sprint plan ([product definition, section 11](../../docs/product-definition.md#11-roadmap-3-months), since replaced by the 3-month roadmap): accounts, stores, Payment Links, Checkout Sessions, memo matching, the payment watcher and the session state machine.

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
- Minimum amount for a link or session: 0.10 USDC (`1000000n`), per pricing (`parsePaymentAmount`).
- Each session gets a unique `MEMO_ID`: a random 63-bit integer (the top bit of the `uint64` is cleared so it fits a signed Postgres `bigint`), never zero, with a unique index; a collision retries. Numeric memos are the most widely supported by exchanges and wallets and are easy to type by hand.

### Receiving account

- One CapiPay receiving account on testnet with a trustline to testnet USDC, issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` (Circle's testnet issuer; mainnet is in the product definition). The trustline means only real USDC can arrive as USDC.
- Setup is a one-off script (T4) run locally by a maintainer: it creates the account with Friendbot and adds the trustline. The secret is used once on that machine and never stored in the repo, CI or the Worker. Week 1 only needs the **public** key (`RECEIVING_ACCOUNT`).
- Test payers get testnet USDC from Circle's faucet (faucet.circle.com, Stellar testnet). The runbook says how.

### Session state machine (`packages/domain`)

```
created → pending → paid
   │         ├→ partially_paid → paid (top-up with the same memo)
   │         │        └→ expired
   │         └→ expired → late_payment → paid
   └→ expired
```

- `refunded` and `partially_refunded` exist in the type but no transition reaches them until week 2. All changes go through `canTransition(from, to)`. No API handler or adapter sets a status directly.
- `created`: the session exists. `pending`: its payment instructions were served. `POST /v1/checkout_sessions` returns the session **without** instructions (the merchant sends the buyer to the checkout); the buyer's `GET /v1/public/checkout_sessions/:id` serves them and moves it to `pending`. Opening a Payment Link creates the session and serves the instructions at once, so it ends in `pending`.
- A payment that reaches a `created` session (memo shared another way) passes through `pending` first.

### Expiry timing

- A session is expired from its `expires_at` instant on (`isExpiredAt`, one definition shared by reconciliation and the sweep).
- Lateness is judged by the **ledger close time** of the payment, not by when the watcher processes it.
- Each watcher tick reconciles the page of payments **first**, then sweeps. The sweep expires open sessions (`created`, `pending`, `partially_paid`) whose `expires_at` is at or before the close time of the newest ledger processed, not wall-clock time, so a payment the watcher has not read yet is never recorded as late. If no new ledger arrives (Horizon down), sessions are not expired until it catches up.
- Once a session is `expired`, a payment can only go through `late_payment` (accepted by default). Earlier partial payments count toward the total; a late total that is still short stays in `late_payment` and later payments add up.

### Reconciliation rules (week 1 part of the exception rules)

The [exception rules](../../docs/product-definition.md#5-exception-rules) are still **Proposed**. Week 1 implements only what moves a session's state and records funds. Anything that moves money waits for week 2. Rows are checked top to bottom:

| Incoming payment | Week 1 behavior |
|---|---|
| Failed transaction, or zero amount | Ignored |
| Not Circle USDC (XLM `payment`, `create_account`, `account_merge`, other issuers) | Unallocated, reason `wrong_asset` |
| USDC with no session match (no memo, an unknown `MEMO_ID`, or a text/hash memo) and under 0.10 | Unallocated, reason `dust` |
| USDC with no session match, 0.10 or more | Unallocated, reason `unknown_memo` |
| USDC, known memo, on a `paid` (or refunded) session | Duplicate: recorded as excess (overpayment), no transition |
| USDC, known memo, after expiry | `late_payment`, then `paid` if the total covers the amount |
| USDC, known memo, on a session already in `late_payment` | Adds to the total and stays `late_payment` until the total covers the amount, then `paid`. A covered late session is already `paid`, so the duplicate row applies |
| USDC, known memo, total < amount, before expiry | `partially_paid`. Later payments with the same memo add up |
| USDC, known memo, total = amount, before expiry | `paid` |
| USDC, known memo, total > amount | `paid`. The excess is recorded as `overpaid_amount` |

- **Dust (deviation, see decision 6):** the product definition records every payment under 0.10 as unallocated. Here a small payment with a known memo counts toward its session (a buyer topping up the last cents), and only unmatched small payments are dust.
- Each on-chain operation is processed exactly once: the Horizon operation ID has a unique constraint, so a replayed tick is a no-op.

### Watcher

- One Durable Object (`PaymentWatcher`) with an alarm every ~5 s. The cursor lives in the DO's SQLite storage, so Neon can scale to zero. On first start the cursor is the newest ledger's paging token: payments made before the watcher existed are not replayed.
- Each tick: `GET /accounts/{RECEIVING_ACCOUNT}/payments?cursor=…&order=asc&limit=200&join=transactions` (the join brings the memo).
  - Only operations **into** the receiving account count (`to` or `account` equals `RECEIVING_ACCOUNT`); outgoing ones (week 2 forwards) are skipped.
  - Handles `payment`, `path_payment_strict_receive`, `path_payment_strict_send`, `create_account` and `account_merge`. Soroban `invoke_host_function` transfers into the account are ignored in week 1 (out of scope).
  - Checks `transaction_successful`, reconciles, then sweeps, and advances the cursor only after the batch is committed.
  - Each tick reads the newest ledger **before** the payments page. If the page is not full, every payment up to that ledger has been seen, so its close time is the page's `watermark`; a full page uses its last payment's time instead. The sweep runs against the watermark, never the wall clock. The first cursor is that ledger's paging token (not `now`, which Horizon would keep re-resolving and skip payments).
  - On a Horizon error or `429`, the tick does nothing and the next alarm backs off exponentially up to 60 s.
- The Horizon calls sit behind the `PaymentSource` port, so a Stellar RPC adapter can replace it (Horizon will be deprecated).

### HTTP API (Hono, `/v1`)

| Method and path | Auth | Purpose |
|---|---|---|
| `POST /v1/accounts` | Admin token (testnet bootstrap) | Create an account and return its API key once |
| `GET /v1/account` | API key | The account, with its payout address |
| `PUT /v1/account/payout_address` | API key | Set the payout address and an optional memo (for exchange payouts, a Decided option) |
| `POST/GET /v1/stores` | API key | Create and list stores |
| `POST/GET /v1/payment_links`, `GET /v1/payment_links/:id`, `POST /v1/payment_links/:id/deactivate` | API key | Manage links. A link is active when created, so creating one needs a payout address (Decided rule); a deactivated link cannot be opened |
| `POST /v1/checkout_sessions`, `GET /v1/checkout_sessions/:id`, `GET /v1/checkout_sessions/:id/events` | API key | API-created sessions and their timeline. `POST` accepts an `Idempotency-Key` header |
| `POST /v1/public/payment_links/:id/sessions` | Public, rate-limited | A buyer opens a link: creates a session, returns instructions |
| `GET /v1/public/checkout_sessions/:id` | Public, rate-limited | Buyer checkout: instructions and status, no merchant data |

- **API keys:** `Authorization: Bearer cpk_test_<52 base32 chars>` (32 random bytes). Stored as SHA-256 hashes, shown once, looked up by hash.
- **Admin token:** the `ADMIN_TOKEN` Worker secret, at least 32 characters, compared in constant time. If it is missing or short, admin requests fail closed.
- **IDs:** prefixed (`acct_`, `store_`, `plink_`, `cs_`, `pay_`) plus 128 random bits, so public IDs cannot be guessed.
- **Rate limiting:** the Workers Rate Limiting binding, keyed by client IP and link: opening a link at most 10 times a minute, the public session `GET` at most 60 times a minute. Over the limit: `429`.
- **Idempotency:** a repeated `POST /v1/checkout_sessions` with the same `Idempotency-Key` and account within 24 h returns the first session.
- The session TTL defaults to 10 min and must be between 5 min and 24 h. Errors use `{ "error": { "code", "message" } }`.

### Data (Postgres)

`accounts` (with `payout_address`, `payout_memo_type`, `payout_memo`), `api_keys`, `stores`, `payment_links`, `checkout_sessions` (unique `memo`, `paid_total`, `overpaid_amount`, nullable `idempotency_key`), `payments` (unique `horizon_operation_id`, nullable `session_id`, `unallocated_reason`), `session_events`. Migrations are plain SQL files, applied by a small script. Local development uses Postgres in Docker. Neon and Hyperdrive are used only in the deployed Worker.

### Stack and versions

Bun 1.4.2 (package manager and test runner), TypeScript, Hono 5, `postgres` (postgres.js, Hyperdrive-compatible), Zod at the HTTP boundary, Wrangler 4. API tests run with `bun test` against the Hono app and a real Postgres; `@cloudflare/vitest-pool-workers` is added in T4 only if the Durable Object needs the Workers runtime to test. Exact versions are pinned in the lockfile.

## Constraints

- Org conventions: English only; Conventional Commits; no AI attribution or Co-Authored-By trailers; every change through a PR to `main`; never commit secrets (Stellar `S…` seeds, tokens, `.env`, `.dev.vars`); every env var documented in `.dev.vars.example`.
- Hexagonal: `packages/domain` imports no framework, SDK or driver. Adapters implement its ports. Wiring happens in `apps/api/src/composition.ts`.
- Tests first for every behavior with a deterministic expected result (red step noted in the PR).
- Testnet only. Never fabricate transaction hashes or check results.

## Delivery strategy

`chained-prs`: about 400 changed lines per PR (lockfiles excluded), each one reviewable alone.

## Tasks

| ID | Task | Issue | PRs | Status |
|---|---|---|---|---|
| T0 | This spec, reviewed and approved by the founder | — | #5 | Merged |
| T1 | Bun workspace, `packages/domain`: money, memo, state machine, reconciliation rules, ports, unit tests. CI (typecheck, test, landing, Gitleaks) | #11 | #6 (workspace, money, memo, CI), #7 (state machine, reconciliation) | Merged |
| T2 | `apps/api` scaffold: Wrangler config, Hono app, Postgres migrations and adapter, API key auth, accounts, payout address, stores | #12 | #15 (payout destination), #16 (scaffold), #17 (Postgres), #18 (endpoints) | Merged |
| T3 | Payment Links and Checkout Sessions: endpoints, payment instructions, SEP-7 URI, public endpoints, rate limiting, idempotency, events timeline | #13 | #19 (links, SEP-7), #20 (sessions, idempotency, timeline), #21 (public checkout, rate limiting) | Merged |
| T4 | Receiving account setup, Horizon adapter, watcher DO, reconciliation wiring, expiry sweep. Testnet runbook with real payments | #14 | #22 (Horizon source), #23 (payment processing), #24 (watcher DO), #25 (testnet tooling, evidence) | Merged |

## Acceptance criteria

- [ ] `bun run typecheck` and `bun run test` pass in CI on every PR. Gitleaks runs on every PR.
- [ ] `packages/domain` has no imports from Hono, Cloudflare, `postgres` or the Stellar SDK.
- [ ] Every status change goes through `canTransition`, and an invalid transition is rejected by a test.
- [ ] Amounts are `bigint` end to end. The API accepts and returns decimal strings, and rejects amounts below 0.10 USDC or with more than 7 decimals.
- [ ] A merchant can create an account (admin token), a store and a Payment Link, and creating a link fails without a payout address.
- [ ] Opening a link creates a session with a unique memo, an expiry between 5 min and 24 h, and a valid SEP-7 URI.
- [ ] On testnet, a real USDC payment with the session memo moves the session to `paid` within two watcher ticks of its ledger closing. Evidence: tx hash plus the session's event timeline.
- [ ] On testnet, a short payment leads to `partially_paid`, and a top-up with the same memo leads to `paid`.
- [ ] A session nobody pays becomes `expired` within one tick of a processed ledger past `expires_at`. A later payment produces `late_payment`. A payment whose ledger closed before `expires_at` is never recorded as late.
- [ ] Opening a link more than 10 times a minute from one IP gets `429`; a repeated `POST /v1/checkout_sessions` with the same `Idempotency-Key` returns the same session.
- [ ] Payments with an unknown memo, under 0.10 USDC, or in XLM are recorded as unallocated with the right reason.
- [ ] Processing the same Horizon page twice changes nothing (idempotency test).
- [ ] README updated: how to run the API locally (Docker Postgres, `wrangler dev`) and the env vars it needs.

## Decisions

Agreed while writing this spec. They still need the founder's approval in review.

| # | Decision | Status |
|---|---|---|
| 1 | Week 1 follows the **Proposed** exception rules for state only, as in the reconciliation table. Nothing moves money before week 2 | Agreed |
| 2 | `MEMO_ID` memos (random, 63 bits) | Agreed |
| 3 | `created` when the session is made, `pending` once the payment instructions are served | Agreed |
| 4 | Hono as the HTTP framework (Proposed in the product definition) | To confirm |
| 5 | Horizon first, behind the `PaymentSource` port, until an RPC provider is chosen | To confirm |
| 6 | Dust is only an **unmatched** payment under 0.10 USDC; a small payment with a known memo counts toward its session. Narrows the Proposed dust rule | To confirm |
| 7 | A `MEMO_TEXT` is never matched to a session, even when it holds the session's digits (it goes to `unknown_memo`, claimable later). The alternative, matching text memos that are exactly the decimal `MEMO_ID`, helps buyers whose exchange only sends text memos | To confirm |
| 8 | A Payment Link is active when created (no separate activation step) | To confirm |

## Progress

- Branch `docs/backend-sprint-1-plan` created from `main` (`a787f92`). Issues #11–#14 opened for T1–T4; working rules in #8 and #9 (issue #10).
- T1 in review as #6 and #7, split to stay near 400 lines. Code audit fixes applied: payment minimum, input caps, the shared expiry boundary, CI on chained PRs, landing checks.
- Docs audit of this spec applied: state diagram, expiry timing, reconciliation order, Horizon operation types, receiving-account setup, auth, rate limiting, idempotency, decisions 6–8.
- T2 in review as #15 → #16 → #17 → #18 (chained, each under ~450 lines). Payout address validation lives in the domain (StrKey checksum, memo bounds). Integration tests run against a real Postgres, locally in Docker and as a CI service.
- T3 in review as #19 → #20 → #21. Sessions start in `created`; the public view or opening a link moves them to `pending` through `assertTransition` and a conditional update. `RECEIVING_ACCOUNT` and the rate limiting bindings are required config (fail closed).
- T4 in review as #22 → #23 → #24 → #25: Horizon adapter behind `PaymentSource` (payments, path payments, `create_account`, `account_merge`), payment recording and expiry sweep in one transaction per payment, the `PaymentWatcher` Durable Object (alarm loop, cron `/ensure`, backoff with `Retry-After`), and testnet tooling with a runbook (`docs/runbooks/testnet-payments.md`). Real testnet receiving and payer accounts created on 2026-12-20; secrets kept outside the repo in `~/.capipay/` (0600).

## Verification evidence

- T1: `bun run typecheck` exit 0; `bun run test` 82 pass, 0 fail on `feat/domain-reconcile`; red step recorded in #6 and #7; Gitleaks clean on the full history.
- T2: 114 domain and 52 API tests pass with Postgres on `feat/12-api-accounts-stores`; red steps recorded in #15–#18. `wrangler dev` served the endpoints against the Docker Postgres, and `wrangler deploy --dry-run` bundles the Worker.
- T3: 118 domain and 94 API tests pass with Postgres on `feat/13-public-checkout`; red steps recorded in #19–#21. On `wrangler dev`, the 11th link open in a minute got `429` and a repeated `Idempotency-Key` returned the same session.
- T4: 118 domain and 133 API tests pass with Postgres on `feat/14-testnet-tooling`. Eight real testnet cases run on 2026-12-20 against `wrangler dev` with the watcher, all Pass: wrong asset (XLM), expiry with nobody paying, exact payment, short payment plus top-up, overpayment, unknown memo, dust, and late payment on the expired session. Tx hashes, event timelines and `payments` rows are in `odd/evidence/backend-sprint-1-testnet.md`. Stored USDC (19.55) matches the receiving account's Horizon balance, with no duplicate operations.

## Next step

Founder reviews this spec and confirms decisions 4–8. T4 (#14) is in review as #22–#25, verified on testnet. After review: deploy the Worker with Hyperdrive.
