# Ledger and automatic payouts

**Objective:** when a session is paid, record who the money belongs to and forward the net amount to the merchant, exactly once.
**Issue:** #31 · **Delivery:** five chained PRs to `main`, at most four open at a time. Merge in order.
**Tests:** `bun run typecheck`, `bun run test` with `TEST_DATABASE_URL` (see `apps/api/compose.yaml`).

## Specs

Month 1 of the [roadmap](../../docs/product-definition.md#11-roadmap-3-months). Requested by the founder on 2026-12-24: "start with the ledger and the automatic forwarding to the merchant, locally".

- **S1. Double entry.** Every movement is a ledger transaction whose entries add up to zero, per network and asset. The database rejects an unbalanced one, and entries are never changed or deleted. Debits are positive.
- **S2. Accounts.** `custody` (what CapiPay holds on chain), `session_held` (paid into a session, not settled yet), `merchant_payable`, `fees` and `unallocated`.
- **S3. Settlement.** When a session becomes `paid`, its amount leaves `session_held`: 1% to `fees`, the rest to `merchant_payable` (1% is **Decided**). Whatever was paid above the amount stays in `session_held`: refunds are a later task. An excess under 0.10 USDC in total when the session is paid goes to the merchant instead, with no fee on it (**Decided** on 2026-12-25), as long as it is on a network and asset being settled. Small payments that arrive after the session was paid stay held.
- **S4. Exactly one payout.** Settling creates one payout per session, network and asset, in the same database transaction as the payment.
- **S5. Never paid twice.** A signed transaction is stored before it is sent, with a deadline. While its result is unknown, only that same transaction is sent again. A new one is built only after the network shows it failed, or its deadline passed in network time and it is not there. One attempt at a time per network.
- **S6. Failures wait and retry.** No destination, no trustline or too little balance keeps the payout pending with its error and a growing delay, up to one hour. Nothing is lost or skipped.
- **S7. The key is isolated.** Only the payout sender reads `PAYOUT_SECRET`. Without it, payments are still detected and payouts wait. It is never logged.

### Rules decided in #40

- The fee rounds down to the 7-decimal unit, in the merchant's favor.
- Up to 24 hours after a session expires, a payment that completes it is settled like any other. After that, the money is held for the buyer and never sent to the merchant (#66, section 5 of the [product definition](../../docs/product-definition.md)).

Out of scope: volume tiers, refunds and claims, webhooks, payout endpoints, network fees in the ledger, several payouts in one transaction, verified payout addresses and cooldown, mainnet keys.

## Tasks

| ID | Task | Specs | Route | Status |
| --- | --- | --- | --- | --- |
| T1 | Ledger rules in the domain | S1, S2, S3 | inline | Done |
| T2 | Ledger and payouts in Postgres (migration 0008) | S1 to S4 | inline | Done |
| T3 | Payout engine: attempts, retries, storage | S4, S5, S6 | inline | Done |
| T4 | Stellar payouts and the sender Durable Object | S5, S7 | inline | Done |

### Pull requests

| # | Branch | Content |
| --- | --- | --- |
| 1 | `feat/31-ledger-rules` | T1 and this spec |
| 2 | `feat/31-ledger-storage` | T2 |
| 3 | `feat/31-payout-engine` | T3 |
| 4 | `feat/31-stellar-payouts` | T4: the Stellar channel |
| 5 | `feat/31-payout-sender` | T4: the sender Durable Object, its configuration and the runbook |

## Log

- **L1 (2026-12-24).** The founder asked for this work while the team reviews #27 to #30. Local only.
- Red steps: T1 and the new modules of T3 and T4 failed to load; T2 with 8 failures; the unsignable payout case with 1.
- After T4, against Postgres 17.6: domain 165 pass, API 220 pass, 0 fail; typecheck passes in both. `wrangler deploy --dry-run` bundles at 400 KiB gzip.
- Signing, hashing and result decoding were checked in local `workerd` with throwaway keys and a fake Horizon.
- Known limits: one payout at a time per network (roughly one every 5 to 10 s); XLM spent on fees is not in the ledger; sessions paid before migration 0008 get no payout.
- Native review of `f5bf432` plus the NUL memo fix up to `1365355`: approved, with 11 non-blocking findings. Follow-up, tests first (12 red):
  - A missing transaction is called expired only 10 minutes of ledger time after its deadline, so a lagging Horizon replica cannot cause a second payment.
  - The destination account, its trustline and CapiPay's balance are checked before signing, so known failures cost no fee and do not hold the queue.
  - A paid session the ledger cannot settle is logged for manual review instead of undoing the payment and stopping the watcher.
  - Unpaid payouts are logged. Without the key, the sender idles instead of failing.
- After the follow-up: domain 165 pass, API 229 pass, 0 fail; typecheck passes.
- Native review of `0a0df85`: approved, with 7 non-blocking findings. Follow-up, tests first (3 red): a destination Horizon answers 400 to only defers its own payout, and a transaction past its deadline or a removed key is logged. The runbook has a query for paid sessions without a payout.
- After it: domain 165 pass, API 231 pass, 0 fail; typecheck passes.
- Still open: retries have no attempt limit (at most one per hour), and a session marked for manual review has no tool to settle it yet.
- Native review of `07f5662`: approved, with 4 suggestions left open (repeated log lines, and one message for both a 400 and a 404).

### Testnet run, 2026-12-24

Local Worker (`wrangler dev`) and Postgres against Stellar testnet with Circle's test USDC. Receiving account `GBJ4Q4WYM7PBHQACDF3AR7WFP75PNW63UGICMAUVWZULV6ACG6ZOHOYN`.

| Case | Paid | Merchant received | Payout transaction |
|---|---|---|---|
| Exact | 4.50 | 4.455 | `202b636ad9c549a089f8e9dfd80318e977461ef64500f7ffdf5395dcf2c6e69d` |
| Short, then top-up | 2.00 + 2.50 | 4.455 | `e1757313a96e2612c5fe945033d583a5818b38b68d189c55563c536387fb70c5` |
| Overpaid | 5.00 of 4.50 | 4.455, and 0.50 stays held | `36ff404688a121fe4417db21ac1ddc66988a29dff1a882f16d5f5c7d71ed2ff4` |
| No trustline, then added | 2.00 | 1.98, after two attempts that signed nothing | `35153761b2a27ff495c22943cea839bf17339d87d576eb0c7a35952a3d2edc85` |
| Worker killed with the payout sent and not confirmed | 3.00 | 2.97, once: the restarted Worker confirmed the same transaction | `6851f438af93125e249251bd64a3800848d179c1d78ddc6c1fff149428af3268` |

Horizon shows exactly these five outgoing payments. The receiving account holds 0.685 USDC, the same as `custody` in the ledger: 0.185 in fees and 0.50 held for the buyer who overpaid.

Not covered on testnet: an expired or failed transaction, and a late payment.

### Delivery, 2026-12-25

#27 to #30 are merged. The work was built on `feat/31-ledger-and-payouts`, and the commits named in this log are there. The five pull requests split its final state by unit, so the fixes made after the native reviews are already in the unit they belong to. Apart from this spec, the last one ends with the same files as that branch.

Native review of the fifth pull request: approved, with 4 non-blocking findings. Follow-up, tests first (1 red): the cron starts the watcher and the payout sender separately, so a watcher that is down no longer keeps a stopped sender from restarting. The sender's real step is now tested with a wrong key, a malformed one and the right one. After it: domain 165 pass, API 234 pass, 0 fail; typecheck passes. Still open: without the key, a loop that is already running logs an error every 15 s.

Native review of the whole chain: approved, with 13 non-blocking findings. Follow-up, tests first (6 red):

- The XLM that CapiPay can spend is checked before signing. Without the fee, the payout waits with its real error instead of holding the queue for about 12 minutes.
- A Horizon request fails after 30 s, for the watcher too. A 429 or 503 to a submission backs off for as long as Horizon asks.
- The runbook says how to apply migration `0008` to a database that already takes payments.
- A test covers the payout of a late payment.

After it: domain 165 pass, API 242 pass, 0 fail; typecheck passes. Still open: a signed transaction that the network refuses for another reason holds the queue until it can be called expired. This is on purpose: a new one before that could pay twice. Also open: a stored mark for sessions that need a manual review, the destination's trustline limit, and `truncate` on the ledger tables.

**Excess under 0.10 USDC, 2026-12-25.** The founder confirmed that it goes to the merchant. S3 has the rule. Tests first (2 red). Before mainnet, the terms the buyer sees must say it. The overpaid case of the testnet run above was over the limit, so it does not change.

**Old sequence numbers, 2026-12-25.** A Horizon server that has not seen the last payout yet gives an old sequence number, and a payout signed with it is refused. The engine now gives the channel the last transaction that reached a ledger, and the channel does not sign while Horizon is behind it: the loop backs off and the payout keeps its attempts. Only a recent transaction of the same account is compared, so a testnet reset or a new account cannot stop the queue. Tests first (2 red).

**Sessions that could not be settled, 2026-12-25.** Until now they only left a log line. The same database transaction that records the payment now writes them to `settlement_failures` (migration `0009`) with the reason, and the runbook has a query for them. Tests first (2 red). Nothing sends an alert yet: someone has to run the query.

**No XLM for the fee, 2026-12-25.** It affects every payout, but each one was given its own growing delay, up to one hour, that went on after the account got XLM. Now the whole queue waits, at most one minute between checks, and no payout uses an attempt. The cause is in the log, not in `last_error`. Tests first (3 red).

**Sender without its key, 2026-12-26.** A sender that was running when `PAYOUT_SECRET` was removed logged the same error every 15 s. Now it logs it once and stops, and the cron starts it again when the key is back. Test first (1 red). `docs/runbooks/testnet-deployment.md` says how to stop and start payouts; the steps were tried on the deployed Worker the same day (below).

**Proposed rules, 2026-12-26.** The founder decided both in #40: the fee rounds down, as in the code, and a late payment settles a session only up to 24 hours after it expires (#66).

### Deployed testnet run, 2026-12-26

The sender of #77, deployed from `main` (`67bbd79`), with Neon and the receiving account `GDB2WKAOAP4CZPWTOCBRIRKWBMGFQJ4NC42UGNGHTPHUIJ67TBBNKZNH` (#80). Every session was paid its exact amount, 0.50 USDC, and the merchant received 0.495. Every payout used one attempt.

| Case | Payout transaction |
|---|---|
| Waiting since before the sender was deployed | `e6b430b5c77f3d04527f58e7505daab0e5634ac9a5b072b6abe489ce98aab380` |
| Same | `47a871258cfad98fc9e7fdf8c905461d62b3cfc1d45632473189a1b25a03bbe5` |
| Same | `6a1bd342b062e8092ba177b33acdc7687321ae34126612402dc98c35d8abf74a` |
| Same | `2f1f94369e2206be5825307d55d715d7aeeb5f8591db97e991e4aaa4d98abef8` |
| Same, paid to the `M…` address without a memo (`bbc1eb27d11a76e680353f4b88bff0e03fe0e28c242c68e10ea32a9949ab17ed`) | `2954294340347c87f22b3bc06bad9746004ed00f401e77e1331a7b168d52c035` |
| Paid while the sender was stopped (`b3ca204fa617832bdb75cfabed892af4f24f1296af8a994fc23e57660a4fc36f`) | `c74e143f3fb7fc29f5cc67f70401dfcb4987c83828853b4a54fe954416522f7e` |

**Stop and start.** After `PAYOUT_SECRET` was deleted, the log showed the message once, 26 s later. A session paid after that was `paid` in 11 s, and its payout stayed `pending` without an attempt for the 90 s we watched. With the secret back, it was confirmed in 28 s.

**Balance.** Horizon shows exactly these six outgoing payments. The account holds 1.23 USDC and the ledger 0.73. The other 0.50 arrived before the watcher ran for the first time, so it was never recorded (`d73b409795…`).
