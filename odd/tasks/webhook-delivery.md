# Webhooks: delivery with retries

**Objective:** send the deliveries that #42 records, with retries, and show each attempt to the merchant.
**Issue:** #43 · **Delivery:** four chained PRs to `main`, below. **Branch:** `feat/43-webhook-delivery`.
**Tests:** `bun run typecheck`, `bun run test` with `TEST_DATABASE_URL` (see `apps/api/compose.yaml`).

## Specs

- **S1. Ports.** A delivery queue port and a sender port; the queue adapter is Cloudflare Queues, wired in the composition root.
- **S2. Delivered.** A `2xx` answer marks the delivery `delivered`, and it is not sent again.
- **S3. Retries.** Any other answer, or a timeout, is retried with a growing delay up to a documented limit, then `failed`.
- **S4. Identity.** Every attempt of one delivery carries the same `webhook-id`. A repeated queue message does not send twice. A result is stored only under the delivery's current claim.
- **S5. Isolation.** A slow or broken endpoint does not delay other merchants.
- **S6. Untrusted URL.** The URL rules apply again at delivery, redirects are not followed, there is a timeout and the answer's body is bounded (never read). An endpoint cannot be on the public host of the API or the checkout, or a subdomain of one, at registration or at delivery.
- **S7. Secret.** The signing secret never appears in a log.
- **S8. Attempts.** Each result is stored and readable by the merchant who owns the endpoint.
- **S9. Runbook.** Local testing and sending again.

### Design

The database row is the source of truth for status, attempt count and next attempt. A Durable Object queues the due rows every ~5 s (~15 s while nothing is due), and the consumer claims one, posts it and records the result. Delays are scheduled in the database, not with queue retries, so a lost or repeated message changes nothing.

### Assumptions (**Proposed**, not product decisions)

- 10 s timeout; delays of 1 min, 5 min, 30 min, 2 h, 6 h, 12 h and 24 h (8 attempts).
- 5 deliveries in flight per endpoint; one message per queue batch.
- The event ID is the delivery ID (`msg_...`): one per event and endpoint.
- No ordering guarantee. The last 50 deliveries are listed. Sending again is a maintainer script.

Out of scope: a screen to see and resend deliveries (#54), disabling an endpoint that keeps failing, cleaning old rows.

## Tasks

| ID | Task | Specs | Route | Status | PR |
| --- | --- | --- | --- | --- | --- |
| T1 | Retry policy and ports in the domain | S1, S3 | inline | Merged (eacc8b2) | 1 |
| T2 | Migration 0011, repository, sender and one attempt | S2 to S7 | inline | Done (5e95ed9) | 2 |
| T3 | Queue adapter, dispatcher, consumer and bindings | S1, S4, S5 | inline | Done (c48c55b, 35268b0) | 3 |
| T4 | Attempts endpoint, resend script and runbook | S8, S9 | inline | Done (7ba8ceb, 68371ec) | 4 |
| T5 | Testnet payment whose `paid` event reaches a test server | S2 | inline | Pending: needs testnet credentials and a public receiver | 4 |
| T6 | Refuse the gateway's own hosts | S6 | inline | Done (ad1e77f) | 2 |
| T7 | Test that a replaced attempt records nothing | S4 | inline | Done (7a5ae89) | 2 |
| T8 | Queue consumer test bindings and daily query count | S1 | inline | Done (4f236d4, 968f7ce) | 3 |
| T9 | Record an attempt only under its current claim | S4 | inline | Done (0e0033f) | 4 |

The PRs stack in this order. PR 2 is over 400 changed lines, mostly tests. PRs 1 to 3 use `Refs #43`; PR 4 uses `Closes #43` only once T5 and every acceptance criterion are done.

## Log

- Baseline at `4e1bcd3`: typecheck passes; domain, checkout and API (278) tests pass.
- RED seen before the code of each task: the new test files failed on the missing exports or modules.
- Local `wrangler dev` smoke test: cron, dispatcher, queue, consumer and a recorded `connection_failed` against an unresolvable host, with the next attempt 60 s later. No Cloudflare resource was created.
- Rebased onto `main` at `78c8876`, after PR 1 was merged.
- T6 RED: nine new cases failed before the rule existed. T7: the test fails with the guard removed. T8 RED: the consumer test failed without `API_KEY_LIMITER`. T9 RED: the late attempt was recorded over a delivery sent again.
- Typecheck, tests and checkout build pass on the heads of PRs 2, 3 and 4: 222 domain and 57 checkout tests, and 319, 324 and 328 API tests.
- Local runs: a database clock that steps backwards, as seen in a Docker virtual machine, makes due-time tests fail at random. They passed 20 times in a row on a Postgres with a steady clock.
- Before the first deployment: create the `capipay-webhooks` queue and apply migration 0011.
- Risk: item 1 (migration), 2 (signing secret, untrusted URL), 4 (leases and claims), 5 (queue and Durable Object).
