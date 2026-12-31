# Runbook: deploy the API, the checkout and the merchant app to testnet

How a maintainer deploys `apps/api`, `apps/checkout` and `apps/merchant` for the testnet demo. Testnet only: no real money.

| Piece | Name | Notes |
| --- | --- | --- |
| Public address of the API | `https://capipay-testnet.pages.dev` | Cloudflare Pages project `capipay-testnet`, in `apps/api/gateway` |
| API | Worker `capipay-api` | Its `workers.dev` address is off. Only the Pages project reaches it |
| Public address of the checkout | `https://capipay-checkout.pages.dev` | Cloudflare Pages project `capipay-checkout`, in `apps/checkout/gateway` |
| Checkout | Worker `capipay-checkout` | Its `workers.dev` address is off. It reaches only `/v1/public/*` of the API |
| Database | Neon project `capipay-testnet` | São Paulo, Postgres 17, fixed at 0.25 CU |
| Connection | Hyperdrive `capipay-testnet` | Query caching off |

## Rules

- **Do not share a payment link until step 4 passes.** The first time the watcher runs, it starts at the newest ledger. A payment sent before that is never recorded.
- Secrets live outside the repository, in `~/.capipay`. Never print a connection string: it contains the password.
- Deploy from an up-to-date `main`.

## Automatic deployment

The `Deploy` workflow deploys the API when a change in `apps/api`, or in a package it uses, reaches `main`: tests, migrations, Worker, and then the public address if it changed. It ends when `/health` answers and the watcher reads past the deployment. The checkout and the merchant app are deployed after the API, and not at all if the API fails.

The code that is live must keep working with the new schema: it runs between the migrations and the new Worker.

It needs three secrets in the `production` environment of GitHub: `CLOUDFLARE_API_TOKEN` (it must be able to edit Workers, Pages and Queues), `CLOUDFLARE_ACCOUNT_ID`, and `TESTNET_DATABASE_URL`, the connection string of step 1.

To deploy it again, open **Actions → Deploy → Run workflow** on `main` and choose `api`. It also deploys any other app with changes that wait to be deployed. If a merge arrives while it waits, GitHub cancels it: start it again.

### If a run stops before the migrations

Nothing changed: neither the database nor the API.

- **`... needs manual steps`:** do what the message says, or what this runbook says about that migration. Then start a run by hand with its file name in `approved_migrations`. To mark a new migration, add a line `-- Manual steps: <what to do first>` to it.
- **`The database has migrations that this version does not`:** someone deployed a branch that is not on `main`. Merge that branch first. Deploying `main` would put an older API back. For the same reason, a revert must keep the migration files that were already applied.

### If a run stops later

- **A migration fails:** all of them are undone, and the Worker is not deployed. Fix the migration.
- **The Worker is not deployed:** the old one runs with the new schema. Fix the cause and start a run.
- **The last check fails:** the new version is live. See [If a check fails](#if-a-check-fails).

The next steps, 1 to 4, are the same by hand: to set it up, or if the workflow cannot run.

## 1. Apply the migrations

Use the owner role and the direct address, the one without `-pooler`:

```bash
cd apps/api
export DATABASE_URL="$(neon connection-string --project-id <neon project id> --role-name neondb_owner)"
bun run migrate
unset DATABASE_URL
```

Migration `0008` has its own order when the database already takes payments: see [testnet-payments.md](testnet-payments.md#3-run-the-api-and-the-watcher).

## 2. Deploy the API

Webhooks need their queue, created once before the first deployment that uses it. Deliveries recorded before are pending and are sent after that deployment. See [webhooks](webhooks.md).

```bash
bunx wrangler queues create capipay-webhooks
```

Then:

```bash
bunx wrangler deploy --durable-objects-code-update-mode immediate
```

**Do not leave the option out.** Without it, the API changes at once, but the watcher and the payout sender can [keep running the old code for up to 5 minutes](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/). With it, both had the new code about 30 seconds later. An interrupted run is repeated, and a payment is never recorded twice.

The secrets already set are kept. The first time, or to change the admin token (at least 32 characters):

```bash
bunx wrangler deploy --durable-objects-code-update-mode immediate --secrets-file ~/.capipay/testnet-api.env   # ADMIN_TOKEN=... and PAYOUT_SECRET=...
```

`PAYOUT_SECRET` is the secret of the receiving account in `wrangler.jsonc`. With it, the Worker sends every pending payout, including the ones recorded before. Without it, payments are still detected and payouts wait.

## 3. Deploy the public address

Only when `apps/api/gateway` changes:

```bash
cd gateway
bunx wrangler pages deploy --branch main
```

## 4. Check it

1. `curl https://capipay-testnet.pages.dev/health` returns `{"ok":true}`.
2. The watcher is reading. This query, run on the Neon database, returns a time less than a minute old:

   ```sql
   select network, watermark, now() - watermark as age from network_watermarks;
   ```

   After the first deployment it can take up to 15 minutes, because Cloudflare needs that long to start a new cron.
3. Pay a session as in [testnet-payments.md](testnet-payments.md#4-pay-and-check). It is `paid` in about 10 seconds.

## Deploy the checkout

The page where a buyer pays. The `Deploy` workflow deploys it when a change in `apps/checkout`, or in a package it uses, reaches `main`.

To deploy it again, open **Actions → Deploy → Run workflow** on `main` and choose `checkout`. If a run fails, fix the cause and start a new one the same way: until one goes well, every push to `main` tries again.

To deploy it by hand, if the workflow cannot run, from `apps/checkout`:

```bash
bun run build
bunx wrangler deploy
```

Only when `apps/checkout/gateway` changes, deploy its public address too:

```bash
rm -f .wrangler/deploy/config.json
cd gateway
bunx wrangler pages deploy --branch main
```

The build writes that file, and Wrangler refuses to deploy the Pages project while it exists. The next build writes it again.

Check it:

1. The [demo link](https://capipay-checkout.pages.dev/pay/plink_wastndwklmg3dohbnddees7hwa) (0.50 test USDC) opens on a phone and on a computer, and shows the QR code. Each visit opens a checkout session.
2. The private API is not reachable. This prints `404`:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' https://capipay-checkout.pages.dev/v1/payment_links
   ```

3. Pay the session from the page with a testnet wallet. The page changes to paid without reloading.

To go back to the version before, run `bunx wrangler rollback` in `apps/checkout`. It changes only the page: the API, the payments and the payouts are not touched. Then revert the change on `main`: the next deployment of the checkout puts the version of `main` back.

## Deploy the merchant app

The page where a business signs in, charges and manages its stores and team. It needs the API deployed first, with `GOOGLE_CLIENT_ID` (the ID of a Google web client whose authorized origins include `https://capipay-app.pages.dev`) and the secret `PIN_SECRET`. Without them, signing in answers `503` and the rest of the API works as before.

The `Deploy` workflow deploys it when a change in `apps/merchant`, or in a package it uses, reaches `main`. To deploy it again, choose `merchant` in **Run workflow**.

By hand, the steps are the ones of the checkout, from `apps/merchant`. The first time, create its Pages project: `bunx wrangler pages project create capipay-app --production-branch main --force`.

Check it:

1. `https://capipay-app.pages.dev` shows the Google button, and signing in opens the start guide.
2. The admin API is not reachable. This prints `404`:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' -X POST https://capipay-app.pages.dev/v1/accounts
   ```

## Stop payouts in an emergency

Use this when payouts go out wrong: a wrong amount, a wrong address, or twice. From `apps/api`, open the log in one terminal and delete the secret in another:

```bash
bunx wrangler tail capipay-api                 # terminal 1
bunx wrangler secret delete PAYOUT_SECRET      # terminal 2
```

Also stop the automatic deployments: `gh workflow disable deploy.yml`. A merge during the stop would deploy new code. That does not stop a run that already started: look for one with `gh run list --workflow deploy.yml` and cancel it with `gh run cancel <id>`.

Wrangler asks you to confirm: answer yes. This deploys at once. Payments are still detected, and new payouts wait as `pending`.

1. **Check that it stopped.** The log shows `PAYOUT_SECRET is not set: payouts are waiting` once. It took 26 seconds when we tried it, but Cloudflare can take up to 5 minutes. Until then, the old version may still be sending. If it keeps sending, [activate the running version again](#if-it-keeps-sending). If you missed the line, check that `bunx wrangler secret list` no longer shows `PAYOUT_SECRET`, and keep the log open for 5 minutes. A quiet database proves nothing: a running sender can wait up to an hour before it tries a payout again.
2. **Look at what was sent** with the first query of [testnet-payments.md](testnet-payments.md#5-check-the-payout). A payment already sent to Stellar cannot be stopped or taken back. A `submitted` payout may have arrived, although CapiPay has not recorded it: look for its transaction hash on Stellar.
3. **Do not change payouts by hand in the database**, and do not pay a `submitted` one from another wallet: the merchant could be paid twice.

### If it keeps sending

Deleting the secret made a new version without it. Activate that same version again, this time replacing the running code at once:

```bash
bunx wrangler deployments status               # copy the version ID that has 100%
bunx wrangler versions deploy <version id>@100% --durable-objects-code-update-mode immediate
```

This builds nothing, so it cannot ship code or need migrations that are not on testnet yet. **Do not run `wrangler deploy` during a stop:** `main` may have both, and the command with `--secrets-file` would also set the secret again. We have not tried this during a stop, and Cloudflare does not document what happens when the version is already active: keep the log open until it shows that payouts are waiting.

### Start again

Once the cause is fixed and deployed:

```bash
bunx wrangler secret put PAYOUT_SECRET
```

Turn the automatic deployments on too: `gh workflow enable deploy.yml`.

The sender starts within a minute or two and sends **every** pending payout. If one of them must not be sent, do not start it: there is no tool to hold a single payout yet (#78). It first checks on Stellar what happened to a `submitted` one, so it does not pay it again.

**If the secret leaked, this is not enough.** Whoever has it can still move the money of the receiving account.

## Move the watcher back

The watcher keeps its place (the cursor) in its Durable Object. It can only be moved back: reading payments again records nothing twice. From any machine with the admin token:

```bash
curl -s -X POST https://capipay-testnet.pages.dev/v1/watcher/cursor \
  -H "authorization: Bearer $ADMIN_TOKEN" -H "content-type: application/json" \
  -d '{"cursor":"<paging token>"}'
```

The answer shows where it was (`previous`). Take the new value from the `paging_token` of a payment to the receiving account on Horizon, and it reads the payments after that one. `0` reads the whole history of the account. A lost cursor needs no action: the watcher starts again from the watermark. If Horizon cannot answer for old ledgers, set `0`: with no cursor, it is the only value accepted.

## After a testnet reset

Stellar resets testnet a few times a year. Accounts, balances and history are deleted, and ledger numbers start again. The log then shows `the network was reset or Horizon changed`, the watermark stops, and no session expires.

1. [Stop payouts](#stop-payouts-in-an-emergency). A payout left as `pending` or `submitted` would be sent on the new network.
2. Create the receiving account again with the same secret, so its address does not change: fund it with Friendbot and add the USDC trustline. Merchants need their accounts and trustlines again too.
3. Move the watcher to `0` with the command above. It reads the new history from the start.
4. Check that the watermark is recent ([step 4](#4-check-it)), then decide which old payouts may be sent before [starting them again](#start-again).

## If a check fails

- **The API answers with errors:** `bunx wrangler rollback --durable-objects-code-update-mode immediate` in `apps/api` returns to the version before. Without the option, the watcher and the payout sender can keep running the broken code for up to 5 minutes. The rollback does not undo migrations, so first check that the older version works with the new tables. If it does not, fix the problem and deploy again. Cloudflare also refuses to go back to a version from before a Durable Object was added, such as the payout sender or the webhook dispatcher. If payouts were stopped, run `bunx wrangler secret list` after the rollback: if it shows `PAYOUT_SECRET`, payouts are on again. To stop only the payouts, see [above](#stop-payouts-in-an-emergency).
- **The time of the watcher is old:** run `bunx wrangler tail capipay-api` in `apps/api` and look for `watcher tick failed`. The watcher keeps its place and reads what it missed once the cause is fixed.
- **The database refuses connections:** see [Limits](#limits).

## Set it up from zero

1. Create the database: `neon projects create --name capipay-testnet --region-id aws-sa-east-1 --pg-version 17 --cu 0.25 --no-set-context`. Its output contains the password. Then do step 1.
2. Create the role of the API, which reads and writes rows but cannot change tables: `neon roles create --name capipay_api --access read_write`.
3. Create the connection with that role and put its ID in `wrangler.jsonc`. The variable keeps the password out of the shell history:

   ```bash
   API_URL="$(neon connection-string --project-id <neon project id> --role-name capipay_api)"
   bunx wrangler hyperdrive create capipay-testnet --caching-disabled --connection-string="$API_URL"
   unset API_URL
   ```

   With caching on, a buyer who already paid could keep seeing an unpaid session for a minute.
4. Create the receiving account ([testnet-payments.md](testnet-payments.md#1-create-the-receiving-account)) and put its public key in `wrangler.jsonc`.
5. Do step 2 (it creates the webhook queue), then create the Pages project once: `bunx wrangler pages project create capipay-testnet --production-branch main --force`. Without `--force`, Wrangler tries to create a Worker instead. Then do steps 3 and 4.
6. Create the Pages project of the checkout once: `bunx wrangler pages project create capipay-checkout --production-branch main --force`. Then [deploy the checkout](#deploy-the-checkout), with its public address.

## Limits

- **The database never sleeps**, because the watcher writes to it every 30 seconds. The free plan of Neon includes 100 CU-hours a month, about 16 days at 0.25 CU. When they run out, the database stops until the next month. Check the usage in the Neon console every week. To bring it back sooner, change to the Launch plan: about USD 19 a month at this size. The watcher then reads the payments it missed.
- **100,000 database queries a day**, the free limit of Hyperdrive. When they run out, the API cannot open sessions and payments are not detected until 00:00 UTC; the watcher then reads what it missed. With no payments and nothing to deliver, the watcher, the payout sender and the webhook dispatcher use about 44,000 a day: about 38,000 for the first two, as measured in [#100](https://github.com/Zer0-Knowledge-Hack/capipay/issues/100), and up to 5,760 for the dispatcher, which makes one query every 15 seconds while nothing is due, so a new webhook can wait that long before it is queued. Cloudflare sends an email at 75%, 90% and 100%.
- **30 requests a minute per IP with an API key**, over all the merchant routes together. Over it, the API answers `429` with the code `rate_limited`. Cloudflare counts per location and approximately, so a client can go a little over. The number is `API_KEY_LIMITER` in `apps/api/wrangler.jsonc`.
- **Merchants are paid only when `PAYOUT_SECRET` is set** (step 2). Until then their payouts are recorded as pending. To check them: [testnet-payments.md](testnet-payments.md#5-check-the-payout).
