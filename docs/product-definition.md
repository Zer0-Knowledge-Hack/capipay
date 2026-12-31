# CapiPay — Product Definition

CapiPay is an API-first crypto payment gateway for stablecoins. It starts with USDC on Stellar and, once Stellar is complete, grows to USDC and USDT on the main networks. LATAM merchants can accept payments and **automate their business flows when a payment happens**, with no forged receipts, no manual bank checks and no paperwork to get started. The verified status of a payment is the source of truth, not a screenshot.

> Status: live on **Stellar testnet**: payment links, public shops with a cart, the hosted checkout, automatic payouts, signed webhooks and the merchant app. Not yet: refunds, identity checks, push notifications, other networks and mainnet. Nothing moves real funds yet. Last updated: 2026-12-30.
> Decisions marked **Decided** were confirmed by the founder. Items marked **Proposed** are recommendations still awaiting explicit approval.

## Quick path (happy path)

1. The merchant signs up, configures a payout wallet (or creates one with Pollar) and creates a **Payment Link**.
2. The merchant shares the link on WhatsApp, Instagram or a website, or creates a **Checkout Session** through the API.
3. The buyer opens the link. A **Checkout Session** is created with a unique memo and an expiry timer.
4. The buyer pays in USDC on Stellar (more networks and USDT follow, see [section 11](#11-roadmap-3-months)). CapiPay detects and reconciles the payment, then marks it `paid`.
5. CapiPay forwards the net amount (amount minus fee) to the merchant's payout wallet **automatically**.
6. The merchant receives a webhook, a push notification and a timeline event, and their process continues automatically.

---

## 1. Problem

- Anyone in LATAM can receive a stablecoin or bank QR payment. **What they cannot do is automate what happens after it.**
- Social sellers today share a bank QR. The buyer sends a receipt that may be forged or show the wrong amount, and the seller has to check their banking app manually.
- SaaS products and digital services cannot continue onboarding or fulfillment automatically when a Stellar payment lands in their wallet.
- Existing automation paths are heavy. For example, Binance Pay is free between users, but automating flows requires Binance Pay for Merchants and a business account. (Founder's observation; not independently verified.)

**Positioning:** *A crypto payment gateway with no bureaucracy and an API ready to use. CapiPay is a gateway, not a wallet.*

## 2. Target customers

| Segment | Channel | In MVP |
|---|---|---|
| Instagram / WhatsApp sellers | Payment Link | Yes (beachhead) |
| Freelancers, digital services (art, design, florists, etc.) | Payment Link | Yes |
| SaaS / apps | API + webhooks | Yes |
| Campaigns / causes | Donation widget | Yes (same engine) |
| In-person merchants (cafés, POS) | QR at the counter, PWA as POS | No (later) |
| Marketplaces / platforms paying on behalf of others | Split payments ("Connect") | No (only if a real customer appears) |

## 3. Core decisions

| Area | Decision | Status |
|---|---|---|
| Networks | **Multichain**, EVM and non-EVM. Stellar is completed first, then the main networks ([why](#why-stellar-first-and-why-more-networks-later)) | Decided (2026-12-24, replaces "Stellar only"; order confirmed 2026-12-26) |
| Assets | **USDC and USDT first**. Native coins (BTC, ETH, XLM) after the stablecoins work. Today: USDC on Stellar | Decided (2026-12-24, replaces "USDC only") |
| Settlement network | The merchant receives the same asset on the network the buyer paid on. Bridging and conversion come later | Proposed |
| Product shape | API-first. Payment Links, dashboard and widgets are clients of the same public API | Decided |
| Custody | Pass-through. **Successful payments are forwarded automatically** to the merchant's payout wallet. CapiPay holds funds only while an exception is unresolved | Decided |
| Payment model | **Persistent Payment Link** plus a **Checkout Session** created when the buyer opens it | Decided |
| Session expiry | Default 10 min, merchant-configurable, **min 5 min, max 24 h** | Decided |
| Payment details on Stellar | The **QR code carries every detail** (address, amount, asset, memo, network). **Copy and paste uses a muxed address** (`M...`), which already holds the session's memo. Address and memo stay for buyers who pay from an exchange | Decided (2026-12-26) |
| Payout wallet | Required before the first link is activated. Connect an existing wallet, use an external address + memo, or create one with Pollar | Decided |
| KYC | **Progressive**: start in minutes with low limits, verify identity to raise them | Decided |
| Client app | **PWA** for this sprint, native app later | Decided |
| Fiscal invoicing | Out of scope. CSV export so merchants can invoice | Decided |
| Local fiat | Kalea integration after the multichain work: the buyer pays in local currency, the merchant receives USDC or USDT, or withdraws to a bank account | Decided (direction) |
| Agentic payments | Puls3 integration, after the multichain work | Decided (direction) |

### Why Stellar first, and why more networks later

**The product is what happens after a payment, not the network.** A merchant wants to share a link, get paid and have the order continue. The network should not be their problem.

- **Stellar first, because small sales work on it.** A payment costs a tiny fraction of a cent, so CapiPay can absorb the network fee and charge a flat 1% even on a small ticket. Circle issues USDC there, and each payment can carry a memo that says which session it belongs to.
- **More networks later, because buyers already hold their stablecoins somewhere.** We expect few of them to hold USDC on Stellar, and the network people use changes from one emerging market to another. Asking a buyer to move funds between networks before paying a small order can lose the sale.
- **One complete network before a second one.** Each network adds its own fees, finality rules, keys and failures. Stellar is complete when a buyer can pay in the hosted checkout, the merchant is paid automatically and their systems receive the signed webhook.

A merchant's integration keeps working when a network is added: same links, same API, same webhooks. To accept the new network, they would only add a payout address on it (**Proposed**, like the settlement network above).

## 4. Payment flow

```
Merchant creates PAYMENT LINK (persistent)  →  shares on WhatsApp / IG / web
        ↓ buyer opens
CHECKOUT SESSION (unique memo, expires 5 min – 24 h, default 10 min)
        ↓ buyer pays USDC
pending → paid | partially_paid | expired
        ↓ paid
Net amount auto-forwarded to merchant payout wallet  +  webhook  +  push  +  timeline event
```

### Session states

```
created → pending → paid ──────────→ refunded | partially_refunded
             │        ↑
             ├→ partially_paid (topped up)
             └→ expired (→ late_payment → paid or refund)
```

Every transition produces a **timestamped event** and a **signed webhook**. The event timeline is CapiPay's traceability layer.

## 5. Exception rules

| Case | Rule | Status |
|---|---|---|
| Underpaid | `partially_paid`, not forwarded. The buyer may top up with the same memo before expiry. The merchant can set an optional tolerance (e.g. accept a shortfall of ≤1%). On expiry, the funds go to a buyer refund claim | Proposed |
| Overpaid | The session amount is forwarded. The excess is held and refundable to the buyer. An excess under 0.10 USDC goes to the merchant without a fee, as stated in the terms | Decided |
| Duplicate payment | Treated as an overpayment, fully refundable | Proposed |
| Late payment (after expiry) | A `late_payment` event. Up to **24 hours** after expiry, a payment that completes the session is settled like any other. After that the money is always returned to the buyer: it is held, never sent to the merchant, and the merchant does not choose | Decided (2026-12-26) |
| Unknown or missing memo | Recorded in the ledger as **unallocated funds**. Claimable by transaction hash | Proposed |
| Dust (< 0.10 USDC) | Recorded as unallocated. No notification, no refund | Proposed |
| Wrong asset | A fake "USDC" cannot arrive, because the account only trusts Circle's issuer. An XLM payment goes to unallocated funds and is claimable | Proposed |
| Merchant refund | Funded from the **merchant's wallet**, since CapiPay holds no balance. The original fee is not returned | Proposed |
| Refund destination | **Never sent automatically to the source address**, because exchanges use shared accounts plus a memo. The buyer gets a claim link and enters their address and memo | Proposed |
| Payout safety | Only to verified addresses. Ownership is proven by signing a challenge, or the address's USDC trustline is checked. Address changes need 2FA and a cooldown | Proposed |
| Disputes | No on-chain chargebacks. **CapiPay does not arbitrate in the MVP.** Optional escrow (Trustless Work) later | Proposed |
| Claim deadline | Still open. Reference: CoinGate applies admin fees after about 90–100 days | Pending |

## 6. Pricing

| Item | Rule | Status |
|---|---|---|
| USDC direct payments | **1% per successful payment, no fixed fee** | Decided |
| Fee rounding | The fee rounds **down** to the 7-decimal unit, so a merchant never pays more than 1% | Decided (2026-12-26) |
| Volume tiers (monthly, automatic, published) | Up to 10,000 USDC: 1% · 10,000–50,000: 0.8% · over 50,000: 0.6% | Decided (thresholds unvalidated) |
| Kalea (local fiat) payments | Percentage plus a fixed fee, calibrated on Kalea's real costs. May have its own minimum ticket | Decided (amounts pending) |
| Minimum link amount | 0.10 USDC (anti-dust) | Decided |
| Network fees on Stellar | Absorbed by CapiPay (they are negligible) | Decided |
| Network fees elsewhere | A minimum amount or fee rule per network, set before that network is enabled. A USDT transfer on TRON cost about USD 2 to 4 in 2026-12, which a 1% fee does not cover on small tickets | Pending |
| Settlement / payouts | Instant and free. No surcharge for faster settlement | Decided |
| Refunds | No issuing fee, but the original fee is not returned | Decided |
| Pass fee to customer | Optional per link (useful for donations) | Decided |
| Donations | Proposed reduced rate (0.5%) | Proposed |
| Split payments (`application_fee`) | **Removed from MVP** | Decided |

**Why there is no fixed fee:** a fixed fee only makes sense when each operation has a real fixed cost (Stripe pays card networks per transaction). On Stellar a USDC transfer costs about 0.00001 XLM, so a fixed fee would only punish micropayments.

### Benchmarks (2026-11)

| Provider | Fee |
|---|---|
| Stripe stablecoins | 1.5%, gas included (no Stellar support) |
| PayPal crypto checkout | 1.5% |
| NOWPayments | 0.5% single currency / 1% with conversion |
| CoinGate | 1% |
| BitPay | 2% / 1.5% / 1% by monthly volume, plus $0.25 |
| Mercado Pago payment link (MX) | 3.49% + MXN 4 + IVA (cheaper with delayed settlement) |
| Yape (PE) / QR Simple (BO) | Free for small sellers |

> In local markets CapiPay competes against **free**. What it sells is a **verified payment in dollars that triggers automation**, not a lower price.

## 7. Competitive landscape (Stellar)

| Product | What it is | Relation to CapiPay |
|---|---|---|
| **Paywit** | SCF #41, $70K awarded, pre-launch. Non-custodial, memo detection, SEP-7, webhooks, SDKs | **Closest competitor.** Developer-focused, no LATAM social-seller focus |
| **StellarTools** (payrouteshq) | Stripe-like billing on Stellar. Africa focus, test mode | Subscription / SaaS billing |
| Kript | SCF #27, $35K. Checkout links plus off-ramp | Secondary competitor |
| Coinflow | Enterprise card and bank pay-in infrastructure | Not a competitor |
| paykit-sdk | TypeScript multi-provider toolkit | Not a competitor |

**Differentiation:** pass-through gateway with automatic forwarding, no-code links for social sellers, multi-store observability in a PWA, a donations engine, and local fiat pay-in through Kalea.

## 8. Observability (the core of the merchant experience)

- **Account → stores (N) → products / prices → payment links → sessions → payments → events.**
- Every sale belongs to a store. Each account has a default store, used when a sale names none.
- **The money of a sale goes to the owner of that sale.** An account is that owner: it has its own payout address, API keys and fees. A business with several branches fits one of these cases:

  | Case | Who is paid | What the brand sees | Status |
  |---|---|---|---|
  | Branches of one company | The company: one account with many stores | Everything, by store | Decided (2026-12-26) |
  | Franchise | Each franchisee, with an account of its own | Reports only. Royalties are paid outside CapiPay | Proposed |
  | Franchise with automatic royalties | Each franchisee, and the royalty goes to the brand | Reports and royalties | Proposed |

- Dashboard filters: store, product, amount, date, status.
- Per-payment timeline of every state transition.
- CSV export (supports fiscal invoicing done outside CapiPay).
- Push notifications (PWA) and signed webhooks.

## 9. Reusable ecosystem pieces

| Need | Option | Note |
|---|---|---|
| Wallet creation | Pollar (embedded wallets, passkeys, sponsored reserves and USDC trustline) | Pricing and who pays sponsorship are unknown |
| Wallet connection | Stellar Wallets Kit (Freighter, LOBSTR, xBull…) | SEP-7 support per wallet needs hands-on testing |
| Payment detection | Stellar RPC / Horizon behind an adapter | Horizon will eventually be deprecated |
| Escrow (later) | Trustless Work (0.3% protocol fee) | Not in MVP |
| Local fiat pay-in | Kalea | Testnet, simulated lifecycle |

**Network facts:** about 0.00001 XLM per operation. An account needs 1 XLM of reserve and each trustline adds 0.5 XLM. USDC issuer (mainnet): `GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN`. USDT reaches Stellar only as USDT0 (LayerZero), not issued there by Tether.

### Networks and assets (checked 2026-12-24)

Contract addresses are checked against the issuer's documentation when each network is added. A token is always identified by network and contract, never by its symbol.

| Network | USDC | USDT | Notes |
|---|---|---|---|
| Stellar | Circle | USDT0 | 7 decimals. Buyers need a trustline |
| Base | Circle | No official one found | |
| Arbitrum, Polygon | Circle | USDT0 | |
| Avalanche, Ethereum | Circle | Tether | Ethereum's fees are too high for small tickets |
| Solana | Circle | Tether | Non-EVM adapter |
| BNB Chain | Binance-Peg, not Circle | Binance-Peg, not Tether | Reported 18 decimals. The merchant must see that it is a pegged token |
| Arc | Circle | — | USDC is the gas token |
| TRON | — | Tether | Popular but costly, see section 6 |
| Robinhood Chain | — | — | Uses USDG. To evaluate |

OUSD (Base, Ethereum, Solana, Tempo) is new: to evaluate once USDC and USDT work.

## 10. Architecture and infrastructure

Everything runs on Cloudflare. The backend is a modular monolith (hexagonal + screaming architecture), and platform-specific pieces stay behind ports so they can be replaced.

| Area | Decision | Status |
|---|---|---|
| Deploy target | Cloudflare for frontend, API and background work | Decided |
| Frontend (PWA) | React + Vite, built and served with the official Cloudflare Vite plugin (runs `workerd` locally) | Decided |
| Backend | TypeScript on Cloudflare Workers, modular monolith | Decided |
| HTTP framework | Hono (Fastify does not fit Workers) | Proposed |
| Database | **PostgreSQL on Neon (Launch plan)**, accessed through Hyperdrive | Decided |
| Multichain core | The domain is network-neutral: networks are CAIP-2 IDs and each one is an adapter behind the same ports ([spec](../odd/tasks/multichain-foundation.md)) | Proposed |
| Payment watcher | **One Durable Object per network**, never per merchant, with alarms, polling by cursor (Stellar RPC / Horizon every ~5 s). The cursor lives in the DO's SQLite so Neon can scale to zero | Decided |
| Webhook delivery | Cloudflare Queues with retries | Decided |
| Session expiry | Durable Object alarms or Cron Triggers | Decided |
| Tooling | Bun as local package manager only. Workers run on `workerd`, not Bun | Decided |
| Signing keys | Workers secrets on testnet, one key per network. Mainnet needs stronger key management | Decided (testnet) |

**Why Postgres and not D1:** D1 runs in auto-commit mode and only `batch()` is transactional, which is a weak fit for a double-entry ledger.

**Why one watcher and not one per merchant:** a single DO polling every 5 s fits inside the included duration, and each extra network adds one more. One DO per merchant would cost about $3.9k/month at 50k merchants.

### Estimated monthly infra cost (official pricing, 2026-11)

| Scenario | Cloudflare | Neon |
|---|---|---|
| 1k payments / month | ~$5 (Workers Paid) | $0–3 |
| 100k payments / month | ~$5–6 | ~$40 (Launch) |
| 2M payments / month | ~$27–37 | ~$172 (Launch) / ~$342 (Scale) |

Database compute is the main infra cost. Infra is still small next to revenue: 2M payments is roughly $40M in volume, or about $280k/month at ~0.7%. The real cost drivers are the Stellar RPC provider, KYC and compliance, and they are not in this model.

### Lock-in

| Piece | Lock-in | Mitigation |
|---|---|---|
| Hono, static assets, Hyperdrive, R2, Neon (plain Postgres) | Low | — |
| Queues | Medium | Behind a port. Handlers must be idempotent (max delay 24 h, 100 retries, 14-day retention) |
| Durable Object watcher | Medium-high | Behind a port, same as the Horizon / RPC adapter |

## 11. Roadmap (3 months)

Decided on 2026-12-24: about three months, from late December 2026 to late March 2027, on solid foundations. It replaces the 30-day sprint plan, whose week 1 is done. On 2026-12-26 Base moved from month 1 to after Stellar is complete. The order inside each month is **Proposed**. Everything runs on test networks until mainnet is approved.

| Month | Core | Networks and assets | Outcome |
|---|---|---|---|
| 1 | Multichain foundation, double-entry ledger, fees, automatic forwarding, signed webhooks ([Standard Webhooks](https://www.standardwebhooks.com)), hosted checkout | USDC on Stellar, complete | A buyer pays in the hosted checkout, and the merchant is paid automatically and notified |
| 2 | Dashboard, refunds and exception handling, OpenAPI | Once Stellar is complete: Base, then USDC on Arbitrum, Polygon and Avalanche. USDT where it is official. Solana | The buyer chooses network and token |
| 3 | Security review, monitoring, limits, mainnet key management | BNB Chain. Then ETH and XLM, then BTC. Evaluate Arc, Robinhood Chain and OUSD | Ready for a mainnet pilot on one or two networks, if legal review allows it |

If time runs short, networks are cut, never security or correctness. Native coins need a price quote with an expiry and a volatility rule, which are product decisions still **Pending**.

**After that:** Kalea (local currency in, bank account out) and Puls3 (agentic payments).

## 12. Known risks

| Risk | Mitigation |
|---|---|
| Buyers rarely hold Stellar USDC | More networks and USDT, then Kalea local pay-in, and Pollar onboarding later |
| Each network adds its own failure modes (finality, reorgs, fees, fake tokens) | One adapter and one watcher per network. Only final payments count. Tokens are matched by contract |
| Buyer pays on the wrong network | The checkout shows one network at a time. Funds sent elsewhere may be unrecoverable, and the checkout says so |
| More keys to protect | One key per network, and a security review before mainnet |
| Regulation (VASP / PSAV) for transmitting third-party funds | Pass-through design, progressive KYC, legal review per country before mainnet. In Bolivia, DS 5384 covers transfer and custody of virtual assets for others |
| AML and Circle address freezes | KYC limits, monitoring of unallocated funds |
| Kalea is still simulated | Demo integration only. No unit economics depend on it |
| Horizon deprecation | Detection behind an adapter |
| Paywit competition | Focus on LATAM social sellers and observability |
| Cloudflare lock-in (Durable Objects, Queues) | Keep them behind ports |
| Neon lists no PCI certification | Card data is out of scope. Re-check if fiat card pay-in is added |

## 13. Open items

- [ ] Approve or adjust the **Proposed** exception rules.
- [ ] Refund claim deadline.
- [ ] Donation rate and the campaign social layer.
- [ ] KYC provider (LATAM coverage, cost per check) and the exact limits.
- [ ] Pollar pricing and who pays account sponsorship.
- [ ] Kalea fees for CapiPay.
- [ ] Validate tier thresholds with real seller volume data.
- [ ] Verify SEP-7 support per wallet.
- [ ] Minimum amount and fee rule per network.
- [ ] Finality rule per network (how many confirmations count as paid).
- [ ] Quote and volatility rules for native coins.
- [ ] Whether to offer pegged tokens (BNB Chain) and under what label.
- [ ] Confirm Hono as the HTTP framework.
- [ ] Choose a Stellar RPC / Horizon provider and add its cost to the infra model.
- [ ] Mainnet key management for the forwarding keys.
