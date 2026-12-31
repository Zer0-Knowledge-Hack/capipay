# Contributing to CapiPay

Every change reaches `main` through a reviewed pull request, and the founder approves scope before work starts. This guide covers how to propose work, build it and get it merged. These rules follow the ones used across Zer0-Knowledge-Hack projects (KALEA, puls3).

> **AI agents:** also read and follow [AGENTS.md](AGENTS.md).

## Quick path

1. **Open an issue** with the Task form, or pick an approved one. Assign yourself and leave a comment.
2. **Branch from an up-to-date `main`**: `<type>/<issue-number>-<short-slug>`.
3. **Write the test first**, then the code. Commit in small units with [Conventional Commits](https://www.conventionalcommits.org).
4. **Run the checks locally**: `bun run format:check`, `bun run lint`, `bun run typecheck` and `bun run test`. `bun run format` applies the formatting. To try the whole flow, `bun run demo` makes real payments on Stellar testnet against the deployed API.
5. **Open a pull request** to `main` with the template filled in. CI must be green, and someone other than the author approves it. It is squash-merged.

A pull request that skips step 1 may be closed without review, even if the code is good. The issue is where scope gets agreed.

## Ground rules

| Rule | Why |
| --- | --- |
| English for code, comments, identifiers, docs, commits and PRs. Customer-facing copy is written in English first and localized to neutral Latin American Spanish (*tú*, no voseo, no regional slang) and Brazilian Portuguese (*você*), only in locale files. Quoted brand examples in `docs/brand/` are the exception | CapiPay targets all of LATAM. See the [brand voice](docs/brand/README.md#6-voice) |
| CapiPay is a payment gateway, not a wallet or an exchange. Custody is pass-through: funds are held only while an exception is resolved. Never claim it is "non-custodial" or that nobody is "responsible" | Legal wording must stay accurate. See the [product definition](docs/product-definition.md#3-core-decisions) |
| Product decisions (pricing, fees, exception rules, limits) belong to the founder and are decided in issues, not in pull requests | Many rules are still marked **Proposed**. Do not turn a Proposed rule into code as if it were Decided without saying so |
| Never commit secrets. Only `*.example` env files are tracked | The repository is public |
| No AI attribution or AI `Co-Authored-By` trailers in commits or PR descriptions. Human co-authors are fine | Human ownership and clean git provenance. CI checks commit messages; PR descriptions follow the same rule |
| Testnet only until mainnet is approved. Never fabricate check results or transaction hashes | Evidence must be real |
| No funding-application or grant material in the repository | The project stands on its own |

## How we work

### Issues

Every piece of work starts from an issue made with the **Task** form (blank issues are disabled; questions use the **Question** form). It has **Context**, **Deliverables**, **Acceptance criteria**, **Tests**, **How to verify**, **Out of scope** and **Depends on**. Read all of them before you start, and check **Depends on**: if a dependency is still open, coordinate with its owner.

Each issue gets:

- **One area label:** `area: docs` · `area: domain` · `area: api` · `area: landing` · `area: infra` · `area: brand`
- **One type label:** `type: feat` · `type: fix` · `type: docs` · `type: chore` · `type: spike`
- **One priority:** `P0` (blocks a deadline) · `P1` · `P2`

Only maintainers can set labels: if you cannot, name the ones you suggest in the issue.

When a pull request to `main` is opened, edited or reopened, the `Auto assign` workflow assigns its author to it (if it has no assignee) and to the open, unassigned issues it closes. An issue referenced with `Refs` is not assigned. It never replaces an assignee: if a linked issue, closed or referenced, belongs to someone else, a bot comment flags it until the next edit after it is resolved. Bot pull requests and pull requests from forks are skipped.

Work that spans several pull requests also gets a spec in [`odd/tasks/`](odd/tasks): objective, scope, design, constraints, delivery strategy, tasks, acceptance criteria, progress and verification evidence. Keep its task table and progress up to date as each pull request lands.

### Where each area lives

| Area label | Folder |
| --- | --- |
| `area: docs` | `docs/` (except `docs/brand/`), `odd/`, root Markdown files |
| `area: brand` | `docs/brand/` |
| `area: domain` | `packages/domain/` |
| `area: api` | `apps/api/` |
| `area: landing` | `apps/landing/`, `apps/checkout/`, `apps/merchant/` |
| `area: infra` | `.github/`, `scripts/`, Cloudflare and Neon configuration |

### Branches

```
<type>/<issue-number>-<short-slug>
```

Examples: `feat/12-payment-watcher`, `docs/3-contributing`, `chore/20-ci`.

- `<type>` is one of `feat`, `fix`, `docs`, `chore`, `ci`, `test`, `spike`.
- Work that needs no issue (docs only, or a PR labelled `no-issue`) uses `<type>/<short-slug>`.
- Always branch from an up-to-date `main`. Delete your branch yourself if you close a PR without merging it. Tags are for releases only.
- Review other people's PRs in a detached worktree (`git worktree add --detach <path> <sha>`). Do not push review branches.

### Commits

- [Conventional Commits](https://www.conventionalcommits.org): `feat(api): add checkout sessions`, `fix(domain): reject expired top-ups`, `docs: add contributing guide`, `ci: scan for secrets`. Use the package name as the scope (`domain`, `api`, `checkout`, `merchant`, `landing`).
- The types are the branch types, plus `build`, `refactor`, `perf` and `revert` when they apply.
- Each commit is one coherent unit, with its tests and docs alongside the behavior.
- Do not mix unrelated changes, formatting sweeps or dependency bumps into a feature commit.
- Never add an AI `Co-Authored-By` trailer or AI attribution (Claude, Cursor, ChatGPT, Copilot, Gemini, Codex…). The `Commit policy` check rejects them, and any subject that is not a Conventional Commit. Human `Co-Authored-By` trailers are allowed: GitHub adds them when it squashes a PR with commits by several people.

## Working on code

### Architecture

- **Hexagonal.** Business rules live in [`packages/domain`](packages/domain), which imports nothing but its own modules: no Hono, Cloudflare, Postgres driver or Stellar SDK. A test enforces this. Frameworks, the database and the chain are adapters behind ports. Wiring happens in one composition root.
- **Money is never a float.** Amounts are `bigint` in USDC's smallest unit (7 decimals: `0.50 USDC = 5000000n`), stored as Postgres `bigint` and sent over the API as decimal strings.
- **One session lifecycle.** Every status change goes through `canTransition()` from `@capipay/domain`. Never set a status directly in an endpoint, adapter or UI.
- **Platform pieces stay replaceable.** Durable Objects, Queues and the Horizon/RPC client sit behind ports ([product definition, section 10](docs/product-definition.md#10-architecture-and-infrastructure)).
- **Validate untrusted input at the boundary** (HTTP bodies, network data) before it reaches the domain.
- **Brand.** UI follows the [brand guide](docs/brand/README.md): functional tokens from `tokens.css`, never raw hex; logo files as they are; no "CP" monogram and no capybara character.

### Tests first

When a change has a runnable, deterministic test with a clear expected result:

1. Write the test and watch it fail (red).
2. Implement until it passes (green).
3. Refactor with the tests still green.

Mention the red step in the PR. Add tests in proportion to risk:

- **Unit:** pure rules, calculations, validation (`packages/domain`).
- **Integration:** API flows and persistence against a real Postgres.
- **End to end:** real payments on Stellar testnet, with their transaction hashes as evidence.

Never weaken or delete a test to make a change pass. Docs-only changes have no test step: check headings, links and wording instead.

### Dependencies

Add a dependency only when it solves a current requirement. Pin new dependencies to exact versions, check their maintenance and license, and review the lockfile diff: treat lockfile and CI changes as security-sensitive. Bun is the package manager (local and CI). Workers run on `workerd`, not Bun.

## Security rules

The repository is **public**. Anything you push can be seen and copied.

- **Never commit secrets:** Stellar secret seeds (`S…`), API keys, admin tokens, passwords, database URLs with credentials, `.env` or `.dev.vars` files.
- Local secrets live in git-ignored files. Read them from the environment and document every new variable in the matching `*.example` file.
- Never expose a secret through frontend code, `VITE_*` variables, logs, screenshots, tests or docs. Missing or malformed secrets fail closed.
- CI runs Gitleaks on every pull request and push to `main`, with a rule for Stellar secret seeds.
- Deployment secrets live in the `production` environment, which only accepts `main`, never in the repository secrets. Pin every action to a commit.
- If you leak a secret, tell the team right away and rotate it. Deleting or amending the commit is not enough.
- Do not open a public issue for a vulnerability. Report it privately through the repository's **Security → Report a vulnerability** form (private vulnerability reporting).

## Pull requests

### Size

Keep a pull request reviewable in about an hour: around **400 changed lines** (additions plus deletions, lockfiles excluded).

If the work is bigger, split it into **chained pull requests** (`B → A → main`):

- Keep at most 4 open PRs in a chain. Every PR except the last one uses `Refs #N`.
- Merge in order. Before `A` merges, record its tip (`git rev-parse A`). After it merges, retarget `B` to `main` if GitHub did not, rebase only `B`'s own commits (`git rebase --onto main <A's old tip> B`), push with `--force-with-lease`, and ask for the final review after that push.
- Never delete `A`'s branch by hand while `A` is unmerged: GitHub closes `B`.
- Never shrink a PR by deleting tests, comments or docs. If a unit really cannot be split, explain why in a "Size exception" section.

### Description

The description is pre-filled from [`.github/pull_request_template.md`](.github/pull_request_template.md). It includes:

- **Summary:** what changed and why, with `Closes #N` or `Refs #N`.
- **Acceptance criteria:** the issue's checklist, ticked.
- **Tests** per layer, with the red step.
- **Verification evidence:** real command output, screenshots or testnet tx hashes. `N/A: non-code change` plus the review checks for docs, brand and CI changes.
- **Notes for reviewers**, and the chain context for chained PRs.

### Closes vs Refs

The `Issue gate` check reads the `- [ ]` checkboxes under **Acceptance criteria** in each referenced issue:

- `Closes #N` (also `Fixes`/`Resolves`, the URL form, and issues linked in the Development sidebar) passes only when **every** acceptance criterion of #N is ticked. Tick them in the issue with evidence, or use `Refs #N`.
- `Refs #N` is for partial work. The check keeps one comment on the PR listing what remains (not on PRs from forks, where it cannot write), and fails if every criterion of an open #N is already ticked: then use `Closes #N`.
- A pull request that changes code must reference an issue. Docs-only changes (Markdown, images, `docs/`, the templates) may skip it. A maintainer can add the `no-issue` label to opt out.
- An issue with no acceptance checklist does not block `Closes`. Editing an issue does not re-run the check: re-run it from the Actions tab or edit the PR description.

### Review and merge

- At least **1 approval from someone other than the author**. The reviewer approves only when every acceptance criterion is met and the issue's **How to verify** steps pass for them. Otherwise they request changes and name the criterion that failed.
- All checks must be green and all conversations resolved. The most recent push must be approved by someone other than its author.
- Address review comments with new commits. Do not force-push over a branch under review, except to rebase a chained PR as above.
- **Squash merge** only. The PR title becomes the commit on `main`, so it is a Conventional Commit: `feat(api): add checkout sessions (#12)`.
- Once enabled, merges go through the **merge queue**, which tests each PR on top of the latest `main` and the PRs ahead of it. Do not update an approved branch only to catch up with `main`.

## Continuous integration

| Workflow | Runs | Checks |
| --- | --- | --- |
| `CI` | Every PR, push to `main` and merge queue run | `check`: `bun install --frozen-lockfile`, `bun run format:check`, `bun run lint` (both cover `apps/landing` too), `bun run typecheck`, `bun run test`, build of `apps/checkout` and `apps/merchant`. `landing`: typecheck and build of `apps/landing` |
| `Commit policy` | Every PR, push to `main` and merge queue run | `verify`: Conventional Commit subjects, no AI `Co-Authored-By` trailers or AI attribution. `policy-tests`: tests of the policy script, the issue gate, auto-assignment and the deployment plan |
| `Secrets` | Every PR, push to `main` and merge queue run | Gitleaks 8.30.1 with the Stellar seed rule |
| `Issue gate` | Every PR to `main` | `issue-gate`: `Closes #N` needs every acceptance criterion of #N ticked; code changes need an issue reference |
| `Auto assign` | Opened, edited or reopened PRs to `main` | `auto-assign`: assigns the author and flags overlaps; not a required check |
| `Deploy` | Every push to `main`, and manual runs from `main` | Deploys to testnet the apps that changed since the last deployment that went well: `landing`, `api` (with its migrations), `checkout` and `merchant`, each after its own typecheck, tests and build. A migration marked `-- Manual steps:` waits for a person ([runbook](docs/runbooks/testnet-deployment.md#automatic-deployment)) |

### Required `main` protection (repository admin)

- Pull requests required, with at least one approval from someone other than the author.
- Required checks (by job name): `check`, `landing`, `scan`, `verify`, `policy-tests` and `issue-gate`. Every required workflow has a `merge_group` trigger; a required check without one never reports in the queue and blocks every merge.
- Squash as the only merge method, through a required merge queue instead of requiring branches to be up to date.
- Stale approvals dismissed on new commits, the most recent push approved by someone other than its author, conversations resolved before merge.
- Automatically delete head branches after merge, so GitHub retargets chained PRs.
- Private vulnerability reporting enabled.
- Direct pushes and force pushes to `main` blocked, administrators included.

## Before you open a PR

- [ ] An approved issue exists and is linked (`Closes` or `Refs`).
- [ ] The branch name and commits follow the conventions above, with no AI attribution.
- [ ] `bun run format:check`, `bun run lint`, `bun run typecheck` and `bun run test` pass locally.
- [ ] Behavior changes come with tests, and the red step was observed (or N/A for non-code changes).
- [ ] Docs, the spec in `odd/tasks/` and `.example` env files are updated if behavior, commands or configuration changed.
- [ ] No secrets, no fabricated evidence, no "non-custodial" or "not responsible" claims, no Spanish or Portuguese outside locale files (quoted brand examples in `docs/brand/` excepted).
- [ ] The PR is under ~400 changed lines, or chained, or it justifies a size exception.

## Questions

Open an issue with the **Question** form.
