# Hosted checkout

**Objective:** a page where a buyer opens a payment link, pays it and sees the status change by itself.
**Issue:** #41 · **Delivery:** four chained PRs to `main`, logic first.
**Tests:** `bun run typecheck`, `bun run test` and `bun run --filter @capipay/checkout build`.

## Specs

- **S1. Paths.** `/pay/plink_...` opens a session and the URL becomes `/session/cs_...`, so a reload does not open another one.
- **S2. Same origin.** The page's Worker passes `/v1/public/*` to the API through a service binding. There is no CORS, and no other path of the API is served.
- **S3. Payment details.** Amount due, asset and issuer, network and a QR code of `sep7_uri`. To pay by hand, one `M…` address with the memo inside (#70). The address and memo on their own are in a closed section, for exchanges. They disappear as soon as the time is up, also without a connection.
- **S4. States.** Waiting, partly paid, checking (time is up, not swept yet), paid, expired, late payment and refunded. Each has a word and its ornament from the brand guide.
- **S5. Polling.** Every 3 to 5 s while a payment can arrive and every 30 s once expired. It stops when paid. Failures wait 5 s to 60 s; a `429` waits 15 s to 60 s.
- **S6. Clock.** The countdown follows the API's `date` header, so a wrong clock on the phone does not hide the payment.
- **S7. Languages.** `en`, `es` and `pt-BR`, only in `src/i18n`. A missing key is a type error.

### Assumptions (not product decisions)

- Exception rules are still **Proposed** (#40), so the copy promises no refund and no acceptance: it sends the buyer to the seller.
- An expired session offers to start again only if nothing was paid.

Out of scope: connecting a wallet in the browser, choosing a network (#50), the dashboard (#54), deployment (#81).

## Tasks

| ID | Task | Specs | Status |
| --- | --- | --- | --- |
| T1 | Session states, paths and API client | S1, S3, S4, S6 | Done |
| T2 | Polling and the three languages | S5, S7 | Done |
| T3 | Pages for each state, with the QR code | S3, S4 | Done |
| T4 | The app, its styles and the Worker that serves it | S1, S2 | In review |
| T5 | One link paid on testnet from a real phone, by copy and paste | all | Done |

One pull request per task, T1 to T4, in this order.

## Log

- Red steps: every test file failed to load before its module existed. Later, 3 failures: the amount that stands out on a partly paid session, a heading for each state, and the clock tolerance. Then 2 for the countdown, which started one second too high, 8 for the asset issuer and 9 for paying by hand with the `M…` address. Last, `?lang=` lost on a new start and a session that stops existing: 1 failure, and two files that did not load.
- `@cloudflare/vite-plugin` stays on 1.72.3: version 2 does not read `wrangler.jsonc` and needs another CLI, and 1.72.4 needs a newer Wrangler than `apps/api` pins.
- The plugin only runs for builds. In development it does not find the API started by this Wrangler, because each one keeps its own registry of local Workers.
- The built app was driven in headless Chromium against a local API and Postgres, with payments recorded through the payment repository, not on the network: opening a link, reading the QR code back, reload, partial payment, connection lost, paid, expired, late payment, inactive and unknown links, rate limit, keyboard and a 320 px screen.
- Paying by hand was changed after a test with a real wallet (Varial): it cannot read the QR code, preselected XLM, and makes the memo easy to forget. The new page was opened in headless Chromium against the testnet API: the `M…` address is the account and memo of the session.
- Paid from a real phone with Varial on testnet, with only the `M…` address: `0604b3168775825b99df6038e20c3f3051c027522b233a4bae58afdf13f53dfd`. The page changed to paid by itself.

## Follow-ups

- A payment made by reading the QR code is not confirmed yet: no wallet is known to read it on testnet (#91).
- The public API does not return the name of the product or the store, so the page shows only the amount.
- It does not return when the session started either, so the countdown has no draining line as in the brand board.
