<p align="center">
  <img src="docs/brand/logo/capipay-mark.svg" alt="CapiPay" width="120">
</p>

<h1 align="center">CapiPay</h1>

<p align="center">
  <strong>Get paid in USDC. Your business keeps going.</strong><br>
  An API-first crypto payment gateway on Stellar for Latin American merchants.
</p>

---

CapiPay lets sellers on WhatsApp and Instagram, freelancers and SaaS products accept **USDC on Stellar** through an API, payment links or a public shop with a cart. Every payment is verified on-chain, so the status of a payment is the truth, not a screenshot. When a payment lands, the net amount is forwarded to the merchant's wallet automatically.

> **Status:** the payment flow is live on **Stellar testnet**: a buyer pays, CapiPay detects it and the merchant receives the money minus 1%. Nothing in this repo moves real funds yet.

| Works on testnet today | Not yet |
|---|---|
| The [hosted page](https://capipay-checkout.pages.dev/pay/plink_wastndwklmg3dohbnddees7hwa) where a buyer pays, in English, Spanish and Brazilian Portuguese | Refunds and identity checks |
| Payment links and checkout sessions, through the API | Other networks, and mainnet |
| Payment detection, by memo or by a single `M…` address | |
| Automatic payouts to the merchant, recorded in a double-entry ledger | |
| Partial, late and excess payments are recognized | |
| Signed webhooks on each status change, with retries | |
| A [merchant app](https://capipay-app.pages.dev) with Google sign-in, stores, teams with roles, products, sales and reports | |
| A [public shop](https://capipay-checkout.pages.dev/shop/store_3i6ifidagb7f43biaeihcj7b2b) for each store, where the buyer pays the whole cart at once | |

## Try it

**Demo link: [capipay-checkout.pages.dev/pay/plink_wastndwklmg3dohbnddees7hwa](https://capipay-checkout.pages.dev/pay/plink_wastndwklmg3dohbnddees7hwa)**. It costs 0.50 test USDC, and you pay it with a Stellar wallet set to **testnet**. Prepare it first, in this order, because a checkout session expires:

1. Fund the account with test XLM. Friendbot creates it:

   ```bash
   curl "https://friendbot.stellar.org?addr=G..."   # your wallet's public address
   ```

2. Add a trustline to testnet USDC in the wallet. The asset code is `USDC` and the issuer is `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`.
3. Get test USDC from [Circle's faucet](https://faucet.circle.com), with the Stellar testnet network selected.

Then pay:

1. Open the [demo link](https://capipay-checkout.pages.dev/pay/plink_wastndwklmg3dohbnddees7hwa). Each visit opens a new checkout session, which expires in one hour.
2. Copy the address that starts with `M`. It already contains the reference of your payment, so it needs no memo.
3. Send exactly 0.50 **USDC** to it from your wallet. Check the asset: some wallets preselect XLM.
4. Keep the page open. It changes to paid by itself in about 15 seconds.

To see a cart, open the [demo shop](https://capipay-checkout.pages.dev/shop/store_3i6ifidagb7f43biaeihcj7b2b), choose products and pay the total in the same way.

To do the same through the public API, open a session. Its `instructions.muxed_destination` is the address to pay:

```bash
curl -X POST https://capipay-testnet.pages.dev/v1/public/payment_links/plink_wastndwklmg3dohbnddees7hwa/sessions
SESSION_ID=cs_...   # the id of the answer above
curl https://capipay-testnet.pages.dev/v1/public/checkout_sessions/$SESSION_ID   # its status
```

## Proof on Stellar

Real testnet transactions of the deployed API. The merchant receives what the buyer paid, minus 1%.

| Sale | Buyer pays CapiPay | CapiPay pays the merchant |
|---|---|---|
| Payment link | 0.50 USDC: [`bbc1eb27…`](https://stellar.expert/explorer/testnet/tx/bbc1eb27d11a76e680353f4b88bff0e03fe0e28c242c68e10ea32a9949ab17ed) | 0.495 USDC: [`29542943…`](https://stellar.expert/explorer/testnet/tx/2954294340347c87f22b3bc06bad9746004ed00f401e77e1331a7b168d52c035) |
| Payment link | 0.50 USDC: [`b3ca204f…`](https://stellar.expert/explorer/testnet/tx/b3ca204fa617832bdb75cfabed892af4f24f1296af8a994fc23e57660a4fc36f) | 0.495 USDC: [`c74e143f…`](https://stellar.expert/explorer/testnet/tx/c74e143f3fb7fc29f5cc67f70401dfcb4987c83828853b4a54fe954416522f7e) |
| Cart of three drinks from a public shop | 1.62 USDC: [`a88e435f…`](https://stellar.expert/explorer/testnet/tx/a88e435f867eca5d816b1167793b0abba19e0e4b84a97abe0ba7f1e4d4b40fd0) | 1.6038 USDC: [`a3563645…`](https://stellar.expert/explorer/testnet/tx/a35636450ed96f1980c18df0e2e6aeb8c1fa92e2abec8d8294d159f1234e8fa6) |

## How it works

1. **Create a payment link or add your products.** Set the prices in USDC and connect a payout wallet.
2. **Share it.** Send the link of the payment or of your shop on WhatsApp, Instagram or your website. Each sale opens a checkout session with its own memo and expiry.
3. **Get paid and keep going.** CapiPay detects the payment on Stellar, marks it `paid` and forwards the net amount to your wallet. It also sends your server a signed webhook.

| | |
|---|---|
| **Networks / assets** | USDC on Stellar. Other networks come after Stellar is complete ([why](docs/product-definition.md#why-stellar-first-and-why-more-networks-later), [roadmap](docs/product-definition.md#11-roadmap-3-months)) |
| **Pricing** | 1% per successful payment, no fixed fee |
| **Custody** | Pass-through: funds are forwarded on success, held only while an exception is resolved |
| **Onboarding** | Planned: progressive KYC, to start in minutes with low limits |

## Repository layout

| Path | What it is |
|---|---|
| [`packages/domain`](packages/domain) | Backend domain: money, memos, the session state machine and payment reconciliation. Pure TypeScript, no framework or SDK imports |
| [`apps/api`](apps/api) | HTTP API on Cloudflare Workers: Hono, Postgres (postgres.js), Zod at the boundary. Accounts, API keys with scopes, sign-in and teams, stores, products and carts, reports, Payment Links and Checkout Sessions, payment detection on Stellar, a double-entry ledger, automatic payouts and signed webhooks with retries |
| [`apps/checkout`](apps/checkout) | Hosted checkout: the page a payment link opens, with the QR code and the live status, and the public shop of a store with its cart |
| [`apps/merchant`](apps/merchant) | Merchant app: home, charge, sales and reports, products and settings, in English, Spanish and Brazilian Portuguese |
| [`apps/landing`](apps/landing) | Marketing landing and [documentation](https://capipay.pages.dev/docs) in English, Spanish and Brazilian Portuguese |
| [`docs/product-definition.md`](docs/product-definition.md) | Product definition: flows, exception rules, pricing, architecture, sprint plan |
| [`docs/brand/`](docs/brand) | Brand guide, design tokens, logo files and boards |

## How to run

One command makes a real payment on **Stellar testnet**, against the deployed API. It needs [Bun](https://bun.sh) 1.4.2 and an internet connection: no database, wallet, keys or environment variables.

```bash
git clone https://github.com/Zer0-Knowledge-Hack/capipay.git
cd capipay
bun install
bun run demo
```

It opens a checkout session, creates a buyer with test money, pays the session's own `M...` address, waits until CapiPay marks it `paid`, and shows the payout to the merchant, 1% less. Every step prints its transaction, so you can check it on Stellar.

`bun run demo --short` pays less first and then the rest, to show what happens with a short payment.

The buyer is new in each run, and its key is never saved. The test USDC comes from the testnet exchange, so the demo needs somebody to be selling it there.

## Run the landing locally

Requires [Bun](https://bun.sh).

```bash
cd apps/landing
bun install
bun run dev      # http://localhost:5173
bun run build    # production build in apps/landing/dist
```

## Run the backend checks

The backend lives in a Bun workspace at the repository root (the landing keeps its own lockfile).

```bash
bun install
bun run format:check
bun run lint
bun run typecheck
bun run test
```

The API integration tests need Postgres. Without `TEST_DATABASE_URL` they are skipped locally (CI always runs them):

```bash
docker compose -f apps/api/compose.yaml up -d --wait
TEST_DATABASE_URL=postgres://capipay:capipay@127.0.0.1:54329/capipay bun run test
```

## Run the API locally

Requires [Bun](https://bun.sh) 1.4.2, [Node.js](https://nodejs.org) 22.19 or later (Wrangler runs on it) and Docker. From an empty folder, in Bash (Git Bash on Windows):

```bash
git clone https://github.com/Zer0-Knowledge-Hack/capipay.git
cd capipay
bun install
docker compose -f apps/api/compose.yaml up -d --wait
cd apps/api
sed "s/^ADMIN_TOKEN=.*/ADMIN_TOKEN=$(openssl rand -hex 32)/" .dev.vars.example > .dev.vars
DATABASE_URL=postgres://capipay:capipay@127.0.0.1:54329/capipay bun run migrate
bun run dev                       # wrangler dev on http://localhost:8787
```

In a second terminal, also in `apps/api`, create a testnet merchant account. The answer has its `api_key`, which is shown only once:

```bash
ADMIN_TOKEN="$(sed -n 's/^ADMIN_TOKEN=//p' .dev.vars)"
curl -X POST localhost:8787/v1/accounts \
  -H "authorization: Bearer $ADMIN_TOKEN" -d '{"name":"My shop"}'
```

That key has the `owner` scope: it can do everything. Give your server a `payments` key instead. It creates links, sessions and stores, changes products and prices, manages the brand, and reads sales and payouts. It cannot change the payout address, the API keys or the webhook endpoints:

```bash
API_KEY=cpk_test_...   # the api_key of the answer above
curl -X POST localhost:8787/v1/api_keys -H "authorization: Bearer $API_KEY" \
  -d '{"name":"My server","scope":"payments"}'
curl localhost:8787/v1/api_keys -H "authorization: Bearer $API_KEY"
KEY_ID=key_...   # the id of the key to revoke, from the list
curl -X POST localhost:8787/v1/api_keys/$KEY_ID/revoke -H "authorization: Bearer $API_KEY"
```

A revoked key stops working at once. To rotate a key, create the new one first: the last `owner` key cannot be revoked. An account holds at most 10 active keys.

Then, with the `owner` key, set a payout address (a Stellar account), create a Payment Link and open it as a buyer:

```bash
curl -X PUT localhost:8787/v1/account/payout_address -H "authorization: Bearer $API_KEY" \
  -d '{"address":"G..."}'
curl -X POST localhost:8787/v1/payment_links -H "authorization: Bearer $API_KEY" \
  -d '{"name":"Latte","amount":"4.50"}'
LINK_ID=plink_...      # the id of the answer above
curl -X POST localhost:8787/v1/public/payment_links/$LINK_ID/sessions   # instructions + SEP-7 URI
```

Every sale belongs to a store. An account starts with a default one (`is_default`), used when a link or a session names no `store_id`. A store can have a `country`, a two-letter ISO 3166-1 code:

```bash
curl -X POST localhost:8787/v1/stores -H "authorization: Bearer $API_KEY" \
  -d '{"name":"Cusco","country":"PE"}'
STORE_ID=store_...     # the id of the answer above
curl -X PATCH localhost:8787/v1/stores/$STORE_ID -H "authorization: Bearer $API_KEY" \
  -d '{"name":"Cusco Centro"}'   # changes only what you send; "country": null removes it
curl -X POST localhost:8787/v1/payment_links -H "authorization: Bearer $API_KEY" \
  -d "{\"name\":\"Latte\",\"amount\":\"4.50\",\"store_id\":\"$STORE_ID\"}"
```

| Error (`422`) | When |
| --- | --- |
| `invalid_country` | The country is not an ISO 3166-1 code |
| `invalid_store` | The store is not of this account, or not one of the person who is signed in |
| `store_required` | The person who is signed in has several stores, and the request names none |

`created_by` is the person who made the sale. It is `null` for a sale from a link or an API key.

`GET /v1/openapi.json` describes the API in OpenAPI 3.1, for generating clients or trying it in a tool such as Postman. Its text is [`apps/api/openapi.json`](apps/api/openapi.json).

This is enough to use the API. To detect a real payment and pay the merchant, you need your own testnet accounts: follow [the testnet payments runbook](docs/runbooks/testnet-payments.md).

Register a webhook endpoint (public `https` only, not on CapiPay's own hosts). The response is the only one that carries its signing secret, and `GET` and `DELETE /v1/webhook_endpoints` list and remove endpoints. An account holds at most 10; an eleventh is rejected with `webhook_endpoint_limit`. Each status change is sent to every endpoint, with retries, and `GET /v1/webhook_endpoints/{id}/deliveries` shows each attempt. Delivery rules, local testing and resending: [webhooks runbook](docs/runbooks/webhooks.md).

```bash
curl -X POST localhost:8787/v1/webhook_endpoints -H "authorization: Bearer $API_KEY" \
  -d '{"url":"https://example.com/hooks"}'
```

### Run the checkout locally

With the API running on port 8787, open the payment link of the example in a browser:

```bash
cd apps/checkout
bun run dev       # http://localhost:5173/pay/$LINK_ID
bun run preview   # the built Worker with its security headers, instead of the dev server
```

`API_ORIGIN` points `bun run dev` to an API on another address.

### Run the merchant app locally

Sign-in needs `GOOGLE_CLIENT_ID` and `PIN_SECRET` in `apps/api/.dev.vars`. Create your own Google web client, with `http://localhost:5174` as an authorized origin. With the API running on port 8787:

```bash
cd apps/merchant
bun run dev       # http://localhost:5174
```

Every env var is documented in [`apps/api/.dev.vars.example`](apps/api/.dev.vars.example); the rate limiting bindings are in [`apps/api/wrangler.jsonc`](apps/api/wrangler.jsonc).

## Stack

In use today:

| Layer | Choice |
|---|---|
| Landing | React + Vite, on Cloudflare Pages |
| Hosted checkout and public shops | React + Vite on Cloudflare Workers |
| Merchant app | React + Vite on Cloudflare Workers |
| Backend | TypeScript and Hono on Cloudflare Workers, modular monolith (hexagonal) |
| Database | PostgreSQL on Neon via Hyperdrive |
| Payment watcher and payout sender | One Durable Object each, using Horizon |
| Webhook delivery | Cloudflare Queues with retries |

See [section 10 of the product definition](docs/product-definition.md#10-architecture-and-infrastructure) for the reasoning and cost model.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening an issue or a pull request. AI agents also follow [AGENTS.md](AGENTS.md).

## License

[Apache 2.0](LICENSE)
