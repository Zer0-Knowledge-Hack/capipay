# Webhooks: delivery with retries

**Objective:** send the deliveries that #42 records, with retries, and show each attempt to the merchant.
**Issue:** #43 · **Delivery:** four chained PRs to `main`, below. **Branch:** `feat/43-webhook-delivery`.
**Tests:** `bun run typecheck`, `bun run test` with `TEST_DATABASE_URL` (see `apps/api/compose.yaml`).

## Specs

- **S1. Ports.** A delivery queue port and a sender port; the queue adapter is Cloudflare Queues, wired in the composition root.
- **S2. Delivered.** A `2xx` answer marks the delivery `delivered`, and it is not sent again.
- **S3. Retries.** Any other answer, or a timeout, is retried with a growing delay up to a documented limit, then `failed`.
- **S4. Identity.** Every attempt of one delivery carries the same `webhook-id`. A repeated queue message does not send twice.
- **S5. Isolation.** A slow or broken endpoint does not delay other merchants.
- **S6. Untrusted URL.** The URL rules apply again at delivery, redirects are not followed, there is a timeout and the answer's body is bounded (never read).
- **S7. Secret.** The signing secret never appears in a log.
- **S8. Attempts.** Each result is stored and readable by the merchant who owns the endpoint.
- **S9. Runbook.** Local testing and sending again.

### Design

The database row is the source of truth for status, attempt count and next attempt. A Durable Object queues the due rows every ~5 s, and the consumer claims one, posts it and records the result. Delays are scheduled in the database, not with queue retries, so a lost or repeated message changes nothing.

### Assumptions (**Proposed**, not product decisions)

- 10 s timeout; delays of 1 min, 5 min, 30 min, 2 h, 6 h, 12 h and 24 h (8 attempts).
- 5 deliveries in flight per endpoint; queue batches of 5.
- The event ID is the delivery ID (`msg_...`): one per event and endpoint.
- No ordering guarantee. The last 50 deliveries are listed. Sending again is a maintainer script.

Out of scope: a screen to see and resend deliveries (#54), disabling an endpoint that keeps failing, cleaning old rows.

## Tasks

| ID | Task | Specs | Route | Status | PR |
| --- | --- | --- | --- | --- | --- |
| T1 | Retry policy and ports in the domain | S1, S3 | inline | Done (fa280cb) | 1 |
| T2 | Migration 0011, repository, sender and one attempt | S2 to S7 | inline | Done (f2a1145) | 2 |
| T3 | Queue adapter, dispatcher, consumer and bindings | S1, S4, S5 | inline | Done (ce7ed3d) | 3 |
| T4 | Attempts endpoint, resend script and runbook | S8, S9 | inline | Done (PR 4 commit) | 4 |
| T5 | Testnet payment whose `paid` event reaches a test server | S2 | inline | Pending: needs testnet credentials and a public receiver | 4 |

Each PR is one commit, in this order, and stacks on the one before. PR 2 is about 420 changed lines, mostly tests. PRs 1 to 3 use `Refs #43`; PR 4 uses `Closes #43` only once T5 and every acceptance criterion are done.

## Log

- Baseline at `4e1bcd3`: typecheck passes; domain, checkout and API (278) tests pass.
- RED seen before the code of each task: the new test files failed on the missing exports or modules.
- Local `wrangler dev` smoke test: cron, dispatcher, queue, consumer and a recorded `connection_failed` against an unresolvable host, with the next attempt 60 s later. No Cloudflare resource was created.
- Before the first deployment: create the `capipay-webhooks` queue and apply migration 0011.
- Risk: item 1 (migration), 2 (signing secret, untrusted URL), 4 (leases and claims), 5 (queue and Durable Object).
