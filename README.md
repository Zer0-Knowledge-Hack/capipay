<p align="center">
  <img src="docs/brand/logo/capipay-mark.svg" alt="CapiPay" width="120">
</p>

<h1 align="center">CapiPay</h1>

<p align="center">
  <strong>Get paid in USDC. Your business keeps going.</strong><br>
  An API-first crypto payment gateway on Stellar for Latin American merchants.
</p>

---

CapiPay lets sellers on WhatsApp and Instagram, freelancers and SaaS products accept **USDC on Stellar** through payment links or an API. Every payment is verified on-chain, so the status of a payment is the truth, not a screenshot. When a payment lands, the net amount is forwarded to the merchant's wallet automatically and their flow continues through webhooks.

> **Status:** the core payment flow (links, checkout sessions, payment detection) runs against **Stellar testnet** and is not deployed yet. Nothing in this repo moves real funds yet.

## How it works

1. **Create a payment link.** Set an amount in USDC and connect a payout wallet.
2. **Share it.** Send it on WhatsApp, Instagram or your website. Each visit opens a checkout session with its own memo and expiry.
3. **Get paid and keep going.** CapiPay detects the payment on Stellar, marks it `paid`, forwards the net amount to your wallet and sends a signed webhook.

| | |
|---|---|
| **Networks / assets** | USDC on Stellar. Other networks come after Stellar is complete ([why](docs/product-definition.md#why-stellar-first-and-why-more-networks-later), [roadmap](docs/product-definition.md#11-roadmap-3-months)) |
| **Pricing** | 1% per successful payment, no fixed fee |
| **Custody** | Pass-through: funds are forwarded on success, held only while an exception is resolved |
| **Onboarding** | Progressive KYC: start in minutes with low limits |

## Repository layout

| Path | What it is |
|---|---|
| [`packages/domain`](packages/domain) | Backend domain: money, memos, the session state machine and payment reconciliation. Pure TypeScript, no framework or SDK imports |
| [`apps/api`](apps/api) | HTTP API on Cloudflare Workers: Hono, Postgres (postgres.js), Zod at the boundary. Accounts, API keys with scopes, payout address, stores, Payment Links and Checkout Sessions so far |
| [`apps/checkout`](apps/checkout) | Hosted checkout: the page a payment link opens, with the QR code and the live status |
| [`apps/landing`](apps/landing) | Marketing landing (static MVP, not functional) in English, Spanish and Brazilian Portuguese |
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
bun run typecheck
bun run test
```

The API integration tests need Postgres. Without `TEST_DATABASE_URL` they are skipped locally (CI always runs them):

```bash
docker compose -f apps/api/compose.yaml up -d --wait
TEST_DATABASE_URL=postgres://capipay:capipay@127.0.0.1:54329/capipay bun run test
```

## Run the API locally

```bash
docker compose -f apps/api/compose.yaml up -d --wait
cd apps/api
cp .dev.vars.example .dev.vars   # then set ADMIN_TOKEN (openssl rand -hex 32)
DATABASE_URL=postgres://capipay:capipay@127.0.0.1:54329/capipay bun run migrate
bun run dev                       # wrangler dev on http://localhost:8787
```

Create a testnet merchant account, which returns its API key once:

```bash
curl -X POST localhost:8787/v1/accounts \
  -H "authorization: Bearer $ADMIN_TOKEN" -d '{"name":"My shop"}'
```

That key has the `owner` scope: it can do everything. Give your server a `payments` key instead. It creates links, sessions and stores, but it cannot change the payout address, the API keys or the webhook endpoints:

```bash
curl -X POST localhost:8787/v1/api_keys -H "authorization: Bearer $API_KEY" \
  -d '{"name":"My server","scope":"payments"}'
curl localhost:8787/v1/api_keys -H "authorization: Bearer $API_KEY"
curl -X POST localhost:8787/v1/api_keys/$KEY_ID/revoke -H "authorization: Bearer $API_KEY"
```

A revoked key stops working at once. To rotate a key, create the new one first: the last `owner` key cannot be revoked. An account holds at most 10 active keys.

Then, with the `owner` key, set a payout address, create a Payment Link and open it as a buyer:

```bash
curl -X PUT localhost:8787/v1/account/payout_address -H "authorization: Bearer $API_KEY" \
  -d '{"address":"G..."}'
curl -X POST localhost:8787/v1/payment_links -H "authorization: Bearer $API_KEY" \
  -d '{"name":"Latte","amount":"4.50"}'
curl -X POST localhost:8787/v1/public/payment_links/$LINK_ID/sessions   # instructions + SEP-7 URI
```

Register a webhook endpoint (public `https` only). The response is the only one that carries its signing secret, and `GET` and `DELETE /v1/webhook_endpoints` list and remove endpoints. An account holds at most 10; an eleventh is rejected with `webhook_endpoint_limit`. Status changes are recorded as pending deliveries; sending them is not built yet.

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

Every env var is documented in [`apps/api/.dev.vars.example`](apps/api/.dev.vars.example); the rate limiting bindings are in [`apps/api/wrangler.jsonc`](apps/api/wrangler.jsonc).

## Planned stack

| Layer | Choice |
|---|---|
| Frontend | React + Vite (PWA), served on Cloudflare |
| Backend | TypeScript on Cloudflare Workers, modular monolith (hexagonal) |
| Database | PostgreSQL on Neon via Hyperdrive |
| Payment watcher | A Durable Object polling Stellar RPC / Horizon |
| Webhooks | Cloudflare Queues with retries |

See [section 10 of the product definition](docs/product-definition.md#10-architecture-and-infrastructure) for the reasoning and cost model.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening an issue or a pull request. AI agents also follow [AGENTS.md](AGENTS.md).

## License

[Apache 2.0](LICENSE)
