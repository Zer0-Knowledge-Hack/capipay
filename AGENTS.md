# Agent instructions: CapiPay

This guide is for AI coding agents (and the people working with them). It defines what CapiPay is, its boundaries and the rules that are never broken. The full process (issues, branches, PRs, CI) is in [CONTRIBUTING.md](CONTRIBUTING.md): read both.

---

## 1. What CapiPay is (and is not)

CapiPay is an **API-first, multichain crypto payment gateway for stablecoins**, for Latin American merchants: social sellers on WhatsApp and Instagram, freelancers, SaaS and donation campaigns.

- **Source of truth:** the verified on-chain status of a payment, never a screenshot or a receipt.
- **Custody:** pass-through. A successful payment's net amount is forwarded to the merchant's payout wallet; CapiPay holds funds only while an exception is resolved. Never claim CapiPay is "non-custodial" or that nobody is "responsible".
- **Framing:** a gateway. **Never** frame CapiPay as a wallet, an exchange or a bank.
- **Networks:** multichain by decision, USDC on Stellar today. Stellar is completed before another network is added ([roadmap](docs/product-definition.md#11-roadmap-3-months)). **Test networks only** until mainnet is approved. Nothing moves real funds.
- **Decisions:** [docs/product-definition.md](docs/product-definition.md) marks each rule **Decided**, **Proposed** or **Pending**. Implement Decided rules. Implement a Proposed rule only when the issue or spec says so, and say so in the PR. Never invent a product rule (fees, limits, refunds, deadlines).

## 2. Repository layout

| Path | Role | Stack | Checks |
| --- | --- | --- | --- |
| `packages/domain/` | Money, memos, session state machine, reconciliation rules, ports | Pure TypeScript | `bun test` (unit) |
| `apps/api/` | Public `/v1` API, Postgres adapter, Horizon adapter, payment watcher and payout sender (Durable Objects) | Cloudflare Workers, Hono (Proposed, to confirm), Postgres (Neon via Hyperdrive) | Unit and integration tests |
| `apps/checkout/` | Hosted checkout: the pages where a buyer pays and the public shop of a store, in `en`, `es`, `pt-BR` | React + Vite, Cloudflare Workers | Unit tests, `bun run build` |
| `apps/merchant/` | Merchant app: sign-in, stores, team, products, charges, links, sales and reports, in `en`, `es`, `pt-BR` | React + Vite, Cloudflare Workers | Unit tests, `bun run build` |
| `apps/landing/` | Marketing landing and public documentation (`/docs`) in `en`, `es`, `pt-BR` | React + Vite, own lockfile | `bun run typecheck`, `bun run build` |
| `docs/` | Product definition, brand guide | Markdown | Review |
| `odd/tasks/` | Specs for multi-PR work: scope, tasks, progress, evidence | Markdown | Review |

`apps/api` lands with backend sprint 1 ([odd/tasks/backend-sprint-1.md](odd/tasks/backend-sprint-1.md)).

## 3. Commands

From the repository root (Bun 1.4.2):

```bash
bun install --frozen-lockfile
bun run format:check
bun run lint
bun run typecheck
bun run test
```

`bun run demo` makes real payments on Stellar testnet against the deployed API. It is not part of the checks: run it only to try the whole flow.

`bun run format` applies the formatting. Biome (`biome.jsonc`) covers `apps/`, `packages/` and the root JSON files, including `apps/landing`; `.github/scripts`, `docs/`, `odd/` and the generated `apps/api/openapi.json` are out of scope.

`apps/api/openapi.json` describes the API. After changing a route, its body, its answer or its errors, update `apps/api/openapi/` and run `bun run openapi` in `apps/api`. A test fails if they differ.

The checkout is part of the root workspace: `cd apps/checkout && bun run build`. `bun run dev` needs the API running (`apps/api`). The merchant app works the same way (`cd apps/merchant`), on port 5174; its sign-in needs `GOOGLE_CLIENT_ID` and `PIN_SECRET` in the API.

The landing has its own workspace: `cd apps/landing && bun install && bun run build`.

Run the checks before reporting work as done. If a check cannot run (no Docker, no network), say exactly which one and why. Never imply it passed.

## 4. Architecture boundaries

- **Domain is pure.** `packages/domain/src` imports only its own modules. `test/boundaries.test.ts` fails on any package import or relative import that leaves `src`. Frameworks, drivers and the chain are adapters behind ports, wired in the composition root.
- **Money is `bigint`** in 7-decimal USDC units. Never `number`, never floats. Decimal strings at the API boundary.
- **State machine integrity.** Session status changes go through `canTransition()` / `assertTransition()` from `@capipay/domain`. Never hardcode a status change in an endpoint, adapter or UI.
- **Idempotency.** Each network operation is processed exactly once (unique operation ID). Queue and webhook handlers must be idempotent.
- **Replaceable platform pieces.** Horizon or Stellar RPC, Durable Objects and Queues stay behind ports.
- **Validate at the boundary.** HTTP bodies, headers and network data are checked before they reach the domain.

## 5. Non-negotiable agent rules

1. **Language:** English only for code, comments, identifiers, docs, commit messages and PR descriptions. Spanish (neutral LATAM, *tú*) and Brazilian Portuguese appear only in locale files and in quoted brand examples in `docs/brand/`.
2. **Git provenance:**
   - Conventional Commits (`feat(scope): ...`, `fix(scope): ...`, `docs: ...`, `chore: ...`).
   - **Never add AI `Co-Authored-By` or AI attribution trailers** (Claude, Cursor, ChatGPT, Copilot, Gemini, Antigravity…) to commits or PR descriptions. Human co-authors are fine. CI rejects them in commit messages, together with subjects that are not Conventional Commits.
   - Do not commit, push or open PRs unless the person you work with asks for it.
3. **PR policy:**
   - Every change enters `main` through a PR, using `.github/pull_request_template.md` with the evidence section filled in.
   - `Closes #N` only when every acceptance criterion is met; `Refs #N` otherwise.
   - About 400 changed lines per PR; chain bigger work.
   - Never merge your own PR. A person other than the author approves it.
4. **Secret hygiene:**
   - Never commit Stellar secret seeds (`S…`), private keys, tokens, passwords or `.env` / `.dev.vars` files.
   - Never paste secrets or private user data into prompts, logs, tests or screenshots.
   - Gitleaks scans every PR and push.
5. **Honest evidence:** never fabricate test results, external service results or Stellar transaction hashes. Testnet hashes in a PR come from real runs.
6. **Tests first:** for behavior with a deterministic expected result, write the failing test before the code, and note the red step in the PR. Never weaken or delete a test to get green.
7. **Scope:** do not implement future work implicitly. Stay inside the issue or spec; note anything else as a follow-up.
8. **Keep this file true:** update it and CONTRIBUTING.md when commands, structure or conventions change.
