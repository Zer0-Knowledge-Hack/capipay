# Runbook: webhooks

How webhooks are delivered, how to test them locally and how to send one again.

## How delivery works

Every change of a session status creates one delivery per webhook endpoint of the account. Every ~5 seconds, or ~15 while nothing is due, the dispatcher puts the due ones on the `capipay-webhooks` queue, and the queue consumer posts them, signed in the [Standard Webhooks](https://www.standardwebhooks.com) format.

| Rule | Value (**Proposed**) |
| --- | --- |
| Delivered | Any `2xx` answer. It is not sent again |
| Retried | Any other answer, a redirect, a failed connection or no answer in 10 seconds |
| Delays between attempts | 1 min, 5 min, 30 min, 2 h, 6 h, 12 h, 24 h |
| Limit | 8 attempts, about 45 hours. Then the delivery is `failed` |
| Deliveries of one endpoint in flight | 5, so a slow one does not take the places of the others |

The delays and the timeout are in `packages/domain/src/webhooks.ts`.

What the receiver can rely on:

- `webhook-id` is the same on every attempt of one delivery. A delivery can arrive more than once, also after a `2xx` answer if CapiPay could not record it, so ignore an ID already processed.
- Deliveries can arrive out of order. Use the `timestamp` in the body, or read the session from the API.
- Redirects are not followed and the body of the answer is never read.

## Read the attempts

The last 50 deliveries of an endpoint, newest first, with each attempt:

```bash
curl localhost:8787/v1/webhook_endpoints/$ENDPOINT_ID/deliveries -H "authorization: Bearer $API_KEY"
```

An attempt has a `response_status`, or an `error`: `timeout`, `connection_failed` or `invalid_url`.

## Test webhooks locally

Endpoint URLs must be public `https`, also locally: `localhost` is rejected, and so are CapiPay's own hosts (the API, the checkout and their preview addresses). Use a tunnel to reach a server on your machine. A tunnel makes that port public while it runs.

1. Start the API as in the [README](../../README.md#run-the-api-locally). `wrangler dev` runs the queue locally: nothing is created on Cloudflare.
2. In a second terminal, start a server that prints what it receives:

   ```bash
   bun -e 'Bun.serve({ port: 9000, async fetch(r) { console.log(Object.fromEntries(r.headers), await r.text()); return new Response(null, { status: 204 }); } })'
   ```

3. In a third one, open a tunnel to it, for example with [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/). It prints a public `https` address:

   ```bash
   cloudflared tunnel --url http://localhost:9000
   ```

4. Register that address with `POST /v1/webhook_endpoints` and keep the `secret` of the answer.
5. Start the dispatcher. Deployed, the cron does this every minute; `wrangler dev` does not run it on its own:

   ```bash
   curl localhost:8787/cdn-cgi/handler/scheduled
   ```

6. Create a checkout session with `POST /v1/checkout_sessions`. Its `checkout_session.created` event reaches your server within about 10 seconds.

Stop the server to see the retries: each attempt appears in [the list](#read-the-attempts).

## Send a delivery again

Use it for a `failed` delivery once the endpoint is fixed, or when the merchant lost one. It works for any delivery, keeps the same `webhook-id` and starts a new series of 8 attempts. The attempts already made stay on record. A delivery being sent at that moment is not changed: try again in a minute. There is no API for it yet (#54).

From `apps/api`, with the delivery ID (`msg_...`) from the list above:

```bash
DATABASE_URL=postgres://capipay:capipay@127.0.0.1:54329/capipay bun run resend-webhook msg_...
```

On testnet, set `DATABASE_URL` as in [step 1 of the deployment](testnet-deployment.md#1-apply-the-migrations), and `unset` it afterwards.
