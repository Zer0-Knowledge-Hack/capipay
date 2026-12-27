# Multichain foundation

**Objective:** make the core network-neutral so a new network is an adapter plus registry entries, with no change to Stellar behavior.
**Branches:** `docs/26-*`, `feat/26-*` · **Delivery:** `ask-on-risk`, four chained PRs, issue #26.
**Tests:** `bun run typecheck`, `bun run test` with `TEST_DATABASE_URL` (see `apps/api/compose.yaml`).

## Specs

Founder decisions of 2026-12-24 (translated; see [product definition, sections 3 and 11](../../docs/product-definition.md)): CapiPay is multichain, EVM and non-EVM, starting with Stellar. USDC and USDT on the main networks come first, native coins (BTC, ETH, XLM) after. Target: 3 months, "with good foundations". KALEA (local currency) and Puls3 (agentic payments) follow.

Status, as in the [product definition](../../docs/product-definition.md):

- **Decided:** CapiPay is multichain, EVM and non-EVM; Stellar is completed first; USDC and USDT come before native coins; the network-neutral core that S1 to S5 and S7 describe.
- **Proposed:** S6, because the settlement network (the merchant is paid on the network the buyer used) is not confirmed.
- **Pending:** for each network other than Stellar, the minimum amount or fee rule, and when a payment counts as final.

- **S1. Network and asset identity.** A network is a [CAIP-2](https://chainagnostic.org/CAIPs/caip-2) ID (`stellar:testnet`, `eip155:8453`), the same convention KALEA uses. An accepted token is `{ network, symbol, decimals, asset }`, where `asset` is the on-chain identity: a symbol alone never identifies a token.
- **S2. One internal amount.** Amounts stay `bigint` with 7 decimals. Incoming token units with more decimals round down; a requested amount in a token with fewer decimals rounds up, so paying it exactly always covers the session.
- **S3. Network-neutral payment.** The domain sees `{ network, operationId, transactionHash, successful, asset, amount, reference, settledAt }`. Memos, issuers and ledgers stay in the Stellar code. A source only returns payments that are final on its network.
- **S4. References per network.** A session has one payment reference per network it can be paid on (a memo on Stellar; an address or a reference key elsewhere), unique per network. An operation ID is unique per network, not globally.
- **S5. Expiry waits for every network.** Each network has its own watermark. A session expires only when **every** network it can be paid on has been read past its expiry. Otherwise a payment on a slower network would be recorded as late.
- **S6. Payout destination per network.** A merchant is paid on the network the buyer used, so destinations are stored per network.
- **S7. Nothing changes for current clients.** Public API paths, fields and values stay as they are. Existing rows are migrated without loss.

Out of scope: adapters for new networks, USDT, bridging, gas sponsorship, ledger and forwarding, new public endpoints, KALEA and Puls3 integrations.

### Adding a network later

1. Add its tokens to the registry, with contract addresses checked against the issuer's own documentation.
2. Write a `PaymentSource` adapter that returns final payments and a watermark.
3. Give it its own watcher Durable Object (own cursor, own backoff), so one slow network never blocks another.
4. Generate its session reference and its payment instructions.
5. Decide its minimum amount and fee rule (founder decision) before enabling it.

KALEA can enter as another way to fund a session, and Puls3 as an API client that pays one. Neither needs the session or the state machine to change.

## Tasks

| ID | Task | Specs | Route | Status | PR |
| --- | --- | --- | --- | --- | --- |
| T1 | Product definition and this spec | all | inline | Done | #27 |
| T2 | Networks, tokens and amount conversion in the domain | S1, S2 | inline | Done | #28 |
| T3 | Network-neutral payments and per-network references (migration 0005) | S3, S4, S7 | inline | Done | #29 |
| T4 | Watermark per network and expiry sweep (migration 0006) | S5, S7 | inline | Done | #30 |
| T5 | Payout destination per network (migration 0007) | S6, S7 | inline | Done | #30 |

## Log

- **L1 (2026-12-24).** The founder approved this scope, local only: no push, pull request, issue or deploy.
- Baseline before any change: domain 133 pass, API 172 pass, 0 fail.
- Red steps: T2 failed on missing exports; T3 with 11 failures and 4 load errors in the API and 2 failures and 2 errors in the domain; T4 with 3 failures; T5 with 5.
- After T5, against Postgres 17.6: domain 157 pass, API 182 pass, 0 fail; typecheck passes in both. Migrations 0005 and 0007 are tested over rows stored in the old schema.
- `payment-repository.test.ts` was rewritten: it guarded the `bigint` memo column, which no longer exists. References are compared as text, and the same out-of-range memos are still tested.
- Migrations 0005 and 0007 drop columns after copying them, so the previous API version cannot run on the new schema: deploy both together. Nothing is deployed today.
- Native review (risk and reliability lenses) approved T1 to T5 with one advisory: a text memo with a NUL character. It predates this work. Reproduced with a failing test and fixed in the Horizon adapter in its own commit.
- Not run yet: a real payment on testnet after these changes. It is the last open criterion of #26.
