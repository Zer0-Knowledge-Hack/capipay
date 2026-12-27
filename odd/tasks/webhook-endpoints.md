# Webhooks: endpoints and signed events

**Objective:** record what must be sent to a merchant for every session status change. Sending is #43.
**Issue:** #42 · **Delivery:** two chained PRs to `main`: the domain rules first, then the API.
**Tests:** `bun run typecheck`, `bun run test` with `TEST_DATABASE_URL` (see `apps/api/compose.yaml`).

## Specs

- **S1. Endpoints.** `POST`, `GET` and `DELETE /v1/webhook_endpoints` with a merchant API key. A merchant never sees or deletes another account's endpoint.
- **S2. Secret.** Format `whsec_` plus 24 random bytes in base64. Returned only by the `POST` that creates the endpoint.
- **S3. URL.** Only `https`, without credentials. Local names and addresses that are not public are rejected.
- **S4. Deliveries.** Every row added to `session_events` creates one delivery per endpoint of the account, in the same database transaction. A payment read twice creates nothing new.
- **S5. Signature.** Standard Webhooks `v1` (HMAC-SHA256), checked against the official library test values. The domain imports no package.
- **S6. Limit.** An account holds at most 10 endpoints, also under concurrent requests. A further `POST` answers 422 `webhook_endpoint_limit`.

### Assumptions (not product decisions)

- The `created` event counts as a status change and is delivered too.
- Event type is `checkout_session.<status>`.
- Deleting an endpoint also drops its pending deliveries.

Out of scope: sending and retries (#43), payout events, a screen to manage endpoints.

## Tasks

| ID | Task | Specs | Route | Status |
| --- | --- | --- | --- | --- |
| T1 | Payload, signature, secret and URL rule in the domain | S2, S3, S5 | inline | Done (712c3b5) |
| T2 | Migration 0010 and deliveries written with every status change | S4 | inline | Done (903925c) |
| T3 | Endpoint routes | S1, S2, S3 | inline | Done (903925c) |
| T4 | Endpoint limit per account | S6 | inline | Done |

## Log

- Baseline at `d88c935`: typecheck passes, API 207 tests pass.
- RED seen before the code: both new test files failed on the missing exports.
- First version: typecheck passes, domain 200 and API 213 tests pass. Cross-provider check of the 6 acceptance criteria: PASS.
- Risk: item 2 (signing secret, URL guard).
- The expiry sweep records each expired session on its own, in batches.
- Review approved; follow-ups fixed before publishing: URL rule rejects 3fff::/20 (`712c3b5`) and the expiry sweep commits in batches of 100 (`903925c`), both RED first. Added coverage for deleting an endpoint with deliveries. Domain 203 and API 216 tests pass.
- Left for later: `POST` creates a second endpoint when retried.
- Endpoint limit (S6): RED first, then domain 203 and API 218 tests and typecheck pass on Bun 1.4.2. Risk: item 4 (row lock); native review approved.
