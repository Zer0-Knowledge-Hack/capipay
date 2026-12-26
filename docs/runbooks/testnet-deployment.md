# Runbook: deploy the API to testnet

How a maintainer deploys `apps/api` for the testnet demo. Testnet only: no real money.

| Piece | Name | Notes |
| --- | --- | --- |
| Public address | `https://capipay-testnet.pages.dev` | Cloudflare Pages project `capipay-testnet`, in `apps/api/gateway` |
| API | Worker `capipay-api` | Its `workers.dev` address is off. Only the Pages project reaches it |
| Database | Neon project `capipay-testnet` | São Paulo, Postgres 17, fixed at 0.25 CU |
| Connection | Hyperdrive `capipay-testnet` | Query caching off |

## Rules

- **Do not share a payment link until step 4 passes.** The first time the watcher runs, it starts at the newest ledger. A payment sent before that is never recorded.
- Secrets live outside the repository, in `~/.capipay`. Never print a connection string: it contains the password.
- Deploy from an up-to-date `main`.

## 1. Apply the migrations

Use the owner role and the direct address, the one without `-pooler`:

```bash
cd apps/api
export DATABASE_URL="$(neon connection-string --project-id <neon project id>)"
bun run migrate
unset DATABASE_URL
```

Migration `0008` has its own order when the database already takes payments: see [testnet-payments.md](testnet-payments.md#3-run-the-api-and-the-watcher).

## 2. Deploy the API

```bash
bunx wrangler deploy
```

The secrets already set are kept. The first time, or to change the admin token (at least 32 characters):

```bash
bunx wrangler deploy --secrets-file ~/.capipay/testnet-api.env   # ADMIN_TOKEN=...
```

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

## Set it up from zero

1. Create the database: `neon projects create --name capipay-testnet --region-id aws-sa-east-1 --pg-version 17 --cu 0.25 --no-set-context`. Its output contains the password. Then do step 1.
2. Create the role of the API, which reads and writes rows but cannot change tables: `neon roles create --name capipay_api --access read_write`.
3. Create the connection with that role and put its ID in `wrangler.jsonc`: `bunx wrangler hyperdrive create capipay-testnet --caching-disabled --connection-string="..."`. With caching on, a buyer who already paid could keep seeing an unpaid session for a minute.
4. Create the receiving account ([testnet-payments.md](testnet-payments.md#1-create-the-receiving-account)) and put its public key in `wrangler.jsonc`.
5. Do step 2, then create the Pages project once: `bunx wrangler pages project create capipay-testnet --production-branch main --force`. Without `--force`, Wrangler tries to create a Worker instead. Then do steps 3 and 4.

## Limits

- **The database never sleeps**, because the watcher writes to it every 5 seconds. The free plan of Neon includes 100 CU-hours a month, about 16 days at 0.25 CU. When they run out, the database stops until the next month and no payment is recorded.
- **Merchants are not paid yet.** Payouts are recorded as pending until the payout sender (#31) is deployed with its secret.
