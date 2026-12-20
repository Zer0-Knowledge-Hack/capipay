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
