# Evidence: backend sprint 1 on Stellar testnet (T4, #14)

A record of every real testnet action for sprint 1, following [the testnet runbook](../../docs/runbooks/testnet-payments.md). Every hash below was returned by Horizon and can be checked on a testnet explorer (for example `https://stellar.expert/explorer/testnet/tx/<hash>`). Secrets live only in `~/.capipay/` on the maintainer's machine (mode `0600`) and are not recorded anywhere.

## Setup (2026-12-20)

| Account | Public key | Role |
|---|---|---|
| Receiving | `GBXLKAPP7GGGZI6FT4QMB3O7IBEGECTYP5LP3DTMELDV6V7ZKHNUHPSG` | CapiPay's testnet receiving account (`RECEIVING_ACCOUNT`) |
| Payer | `GCUQKVZAOWBFTG5LYM2LWU7IZBHO77UXRQ5OVXF553QUO64GGHI3JBXC` | Test buyer; also the merchant's payout address |

| Step | Transaction hash | Ledger close (UTC) |
|---|---|---|
| Receiving account created (Friendbot, 10,000 XLM) | `ae58ad309886636fb8faf3c723be1e0a8abc772729a58224cbdf78656a9f18aa` | 2026-12-20 14:23:26 |
| Receiving trustline to testnet USDC | `5c0eba3697140db34173d9289481cc63aeced82f09e0ff9610c21bacabd35b73` | 2026-12-20 14:23:31 |
| Payer account created (Friendbot) | `3c7f47514872570fa87ad913a48bccb29c81b9e9601a46bde428f6cc1d111ecd` | 2026-12-20 14:23:36 |
| Payer trustline to testnet USDC | `70c0a92dd3d2a0b6a37192e54ab66af259f231a7bdb7dc86a1a3051658ecc936` | 2026-12-20 14:23:41 |

Checked on Horizon right after: both accounts hold 9999.99999 XLM and a `USDC` balance line of `0.0000000` (issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`).

## Local stack

- API and watcher: `wrangler dev --test-scheduled` (workerd) on the branch `feat/14-testnet-tooling`, with the local Docker Postgres (migrations 0001–0004).
- Watcher started with `GET /__scheduled`. Horizon: `https://horizon-testnet.stellar.org`.
- Merchant: account `acct_bod7kmstnufzubiucbyiqx3k2m`, payout address = the payer above, Payment Link `plink_4ssoq7ixze3cy4q4eoeoazumyu` (4.50 USDC, TTL 600 s). The API key is not recorded.

## Cases

| # | Case | Transaction hash | Result in CapiPay | Expected | Status |
|---|---|---|---|---|---|
| 1 | 1 XLM with `MEMO_ID` 1 | `b9f85191a36fd2da0da1f52fb55f0196f9892c962822b8eade873c5f85f22aee` | `payments` row: XLM, 1.0000000, memo `id:1`, `unallocated_reason = wrong_asset`, ledger 2026-12-20 14:25:36, read by the watcher within one 15 s check | Unallocated, `wrong_asset` | Pass |
| 2 | Nobody pays: session `cs_o5mhupx5dgh3ufqxmic2f64uuu` (4.50 USDC, TTL 600 s, memo `989446844936846797`, `expires_at` 2026-12-20T14:36:12.153Z) | None (no payment sent) | Events: `created` 14:26:12.153, `created → pending` 14:26:12.164, `pending → expired` 14:36:19.421 (7.3 s after `expires_at`, on the first watcher tick past it). Public `GET` returns `status: expired`, `paid_total: 0.00`, `instructions: null` | `expired` within one tick of `expires_at` | Pass |
| 3 | Exact payment: 4.50 USDC to `cs_n62f2duxk3u445z75mv5xsjocy` (memo `4246150295399290916`) | `c3fc6277b7bc16f2c3e5c5de3628390a112d003ff4cdd57b8e91840a8dd69df6` | Ledger 15:45:01. Events: `created` 15:44:52.569, `created → pending` 15:44:52.617, `pending → paid` 15:45:07.250. `paid_total` 4.50, `overpaid_amount` 0.00 | `paid` | Pass |
| 4 | Short payment then top-up: 2.00 + 2.50 USDC to `cs_n4774civoqnl5ecschnuei2bie` (memo `8097921516079095418`) | `4e0a4f076c0c6df85385ad963b2536dabec8f990ce8110e61c89d70cdb430a38`, then `d7e9f91ca12cc9e2d398d2238b80cf57278954c607e517a6fd295b4eda2179fc` | Ledgers 15:45:06 and 15:46:11. Events: `created` 15:44:52.723, `created → pending` 15:44:52.739, `pending → partially_paid` 15:45:07.269 (`paid_total` 2.00), `partially_paid → paid` 15:46:15.420. `paid_total` 4.50 | `partially_paid`, then `paid` | Pass |
| 5 | Overpayment: 5.00 USDC to `cs_rofm435qv7k5mhjqna7prndiny` (memo `1937007173962725109`) | `683ae2a4f831527587b8ba6418b0ab5eb4ab204201d15766b84c4061efa118f1` | Ledger 15:45:11. Events: `created` 15:44:52.829, `created → pending` 15:44:52.845, `pending → paid` 15:45:12.894. `paid_total` 5.00, `overpaid_amount` 0.50 (recorded only, nothing refunded) | `paid` with 0.50 overpaid | Pass |
| 6 | Unknown memo: 1.00 USDC with `MEMO_ID` 1 | `d07885de3df7b35288c23e4b3e50a816b740e7045f817e27201d4f42d3edd1a5` | Ledger 15:45:16. `payments` row: USDC, 1.0000000, memo `id:1`, no session, `unallocated_reason = unknown_memo` | Unallocated, `unknown_memo` | Pass |
| 7 | Dust: 0.05 USDC with no memo | `4275ac2f23274dff2ce1389abe62a21be5a80ddeb4d2506c0945dd872e7e48ef` | Ledger 15:45:21. `payments` row: USDC, 0.0500000, no memo, no session, `unallocated_reason = dust` | Unallocated, `dust` | Pass |
| 8 | Late payment: 4.50 USDC to the session expired in case 2 (`cs_o5mhupx5dgh3ufqxmic2f64uuu`, memo `989446844936846797`) | `7ed67ce4a87285cb4e76646d85ac0ac9cd83b1b550aa192bbb41ca0ae9c99082` | Ledger 15:45:26. Events after case 2: `expired → late_payment` 15:45:29.862, `late_payment → paid` 15:45:29.864. `paid_total` 4.50 | `late_payment`, then `paid` | Pass |

Payer funding: 40 USDC from Circle's testnet faucet, tx `018fa051f753fcd23d15a4af17c3def1250fced8b1f342ce4745c83c47e9cffd` (2026-12-20 15:44:06).

## Reconciliation check

- `payments` holds 8 rows with 8 distinct Horizon operation IDs: no payment was stored twice.
- Sum of stored USDC payments: 19.5500000. Receiving account USDC balance on Horizon after the cases: 19.5500000. They match.
- Timelines were read through `GET /v1/checkout_sessions/:id/events` with the merchant's API key (not recorded here); `payments` rows were read from the local Postgres.
- Every applied payment reached its session within one watcher tick (about 1 to 6 s after the ledger closed).
