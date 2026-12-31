import { describe, expect, test } from "bun:test";
import { memoReference, reconcile, signWebhook, type IncomingPayment } from "@capipay/domain";
import { ACCEPTED_TOKENS, STELLAR_TESTNET } from "../src/networks";
import { createPaymentRepository } from "../src/payment-repository";
import { OWN_HOSTS } from "../src/webhook-url";
import { useApi, type Json } from "./api";
import { hasDatabase } from "./db";

const URL_A = "https://example.com/hooks";

/** The deployed API and checkout, and preview addresses of both. */
const OWN_URLS = [
  "https://capipay-testnet.pages.dev/hooks",
  "https://CapiPay-Testnet.Pages.dev./hooks",
  "https://1a2b3c4d.capipay-testnet.pages.dev/",
  "https://capipay-checkout.pages.dev/",
  "https://my-branch.capipay-checkout.pages.dev./",
];

// A Pages project added or renamed under apps/*/gateway has to be refused too.
test("every public address in the gateway configurations is one of CapiPay's own hosts", async () => {
  for (const app of ["api", "checkout"]) {
    const config = await Bun.file(new URL(`../../${app}/gateway/wrangler.jsonc`, import.meta.url)).text();
    const [, name] = /"name":\s*"([^"]+)"/.exec(config)!;
    expect(OWN_HOSTS).toContain(`${name}.pages.dev`);
  }
});

describe.skipIf(!hasDatabase)("webhooks", () => {
  const { db, call, newMerchant } = useApi();

  const register = async (key: string, url = URL_A) => {
    const res = await call("POST", "/v1/webhook_endpoints", key, { url });
    expect(res.status).toBe(201);
    return res.body;
  };
  const openSession = async (key: string) => {
    const res = await call("POST", "/v1/checkout_sessions", key, { amount: "5.00" });
    expect(res.status).toBe(201);
    return res.body;
  };
  /** The delivered event types of one endpoint, oldest first. */
  const delivered = async (endpointId: string) => {
    const rows = await db.sql()`select payload from webhook_deliveries where endpoint_id = ${endpointId} order by session_event_id`;
    return rows.map((r) => JSON.parse(r.payload as string) as Json);
  };
  const types = async (endpointId: string) => (await delivered(endpointId)).map((p) => p.type);

  const pay = async (sessionId: string, amount: bigint, operationId: string, settledAt = new Date()) => {
    const [ref] = await db.sql()`select value from session_references where session_id = ${sessionId}`;
    const payment: IncomingPayment = {
      network: STELLAR_TESTNET,
      operationId,
      transactionHash: `tx${operationId}`,
      successful: true,
      asset: ACCEPTED_TOKENS[0]!.asset,
      amount,
      reference: memoReference(BigInt(ref!.value)),
      settledAt,
    };
    return createPaymentRepository(db.sql()).recordPayment(payment, (session) => reconcile({ payment, session, accepted: ACCEPTED_TOKENS }));
  };

  test("a merchant creates, lists and deletes its endpoints; the secret is shown once", async () => {
    const { api_key } = await newMerchant();
    const created = await register(api_key);
    expect(created).toEqual({
      id: expect.stringMatching(/^we_/),
      url: URL_A,
      created_at: expect.any(String),
      secret: expect.stringMatching(/^whsec_/),
    });
    // The secret is usable to sign.
    expect(await signWebhook(created.secret, "msg_1", 1, "{}")).toStartWith("v1,");

    const list = await call("GET", "/v1/webhook_endpoints", api_key);
    expect(list.status).toBe(200);
    expect(list.body).toEqual({ data: [{ id: created.id, url: URL_A, created_at: created.created_at }] });

    const removed = await call("DELETE", `/v1/webhook_endpoints/${created.id}`, api_key);
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ id: created.id, deleted: true });
    expect((await call("GET", "/v1/webhook_endpoints", api_key)).body).toEqual({ data: [] });
    expect((await call("DELETE", `/v1/webhook_endpoints/${created.id}`, api_key)).status).toBe(404);
  });

  test("another account neither sees, deletes nor receives anything", async () => {
    const owner = await newMerchant();
    const other = await newMerchant();
    const endpoint = await register(owner.api_key);
    expect((await call("GET", "/v1/webhook_endpoints", other.api_key)).body).toEqual({ data: [] });
    expect((await call("DELETE", `/v1/webhook_endpoints/${endpoint.id}`, other.api_key)).status).toBe(404);
    await openSession(other.api_key);
    expect(await delivered(endpoint.id)).toEqual([]);
    expect((await call("GET", "/v1/webhook_endpoints", owner.api_key)).body.data).toHaveLength(1);
  });

  test("an account holds at most 10 endpoints, also when they are requested at once", async () => {
    const { api_key } = await newMerchant();
    const create = () => call("POST", "/v1/webhook_endpoints", api_key, { url: URL_A });
    const results = await Promise.all(Array.from({ length: 13 }, create));
    expect(results.map((r) => r.status).sort()).toEqual([...Array<number>(10).fill(201), 422, 422, 422]);
    expect(results.find((r) => r.status === 422)!.body.error.code).toBe("webhook_endpoint_limit");
    const list = (await call("GET", "/v1/webhook_endpoints", api_key)).body.data;
    expect(list).toHaveLength(10);

    // Deleting one frees its place, and another account is not affected.
    await call("DELETE", `/v1/webhook_endpoints/${list[0].id}`, api_key);
    expect((await create()).status).toBe(201);
    expect((await create()).status).toBe(422);
    await register((await newMerchant()).api_key);
  });

  test("rejects a URL that is not public https, and a request without a key", async () => {
    const { api_key } = await newMerchant();
    for (const url of ["http://example.com/", "https://127.0.0.1/"]) {
      const res = await call("POST", "/v1/webhook_endpoints", api_key, { url });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe("invalid_webhook_url");
    }
    expect((await call("POST", "/v1/webhook_endpoints", undefined, { url: URL_A })).status).toBe(401);
    expect((await call("GET", "/v1/webhook_endpoints", api_key)).body).toEqual({ data: [] });
  });

  test("rejects a URL on CapiPay's own public hosts", async () => {
    const { api_key } = await newMerchant();
    for (const url of OWN_URLS) {
      const res = await call("POST", "/v1/webhook_endpoints", api_key, { url });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe("invalid_webhook_url");
    }
    expect((await call("GET", "/v1/webhook_endpoints", api_key)).body).toEqual({ data: [] });
  });

  test("every status change creates one delivery per endpoint, and a repeated payment none", async () => {
    const { api_key } = await newMerchant();
    const first = await register(api_key);
    const second = await register(api_key, "https://example.org/");
    const session = await openSession(api_key);
    expect((await call("GET", `/v1/public/checkout_sessions/${session.id}`)).status).toBe(200);

    expect(await pay(session.id, 20_000_000n, "101")).toBe("applied");
    expect(await pay(session.id, 30_000_000n, "102")).toBe("applied");
    expect(await pay(session.id, 30_000_000n, "102")).toBe("duplicate");

    const expected = ["created", "pending", "partially_paid", "paid"].map((s) => `checkout_session.${s}`);
    expect(await types(first.id)).toEqual(expected);
    expect(await types(second.id)).toEqual(expected);
    const paid = (await delivered(first.id)).at(-1)!;
    expect(paid.data).toMatchObject({ id: session.id, status: "paid", previous_status: "partially_paid", amount: "5.00", paid_total: "5.00" });
  });

  test("a step a payment only passes through does not carry its money", async () => {
    const { api_key } = await newMerchant();
    const endpoint = await register(api_key);
    const events = async () => (await delivered(endpoint.id)).map((p) => [p.data.status, p.data.paid_total]);

    // Never opened by the buyer, so one payment takes it from created through pending to paid.
    const onTime = await openSession(api_key);
    await pay(onTime.id, 50_000_000n, "301");
    expect(await events()).toEqual([
      ["created", "0.00"],
      ["pending", "0.00"],
      ["paid", "5.00"],
    ]);

    await db.sql()`delete from webhook_deliveries where endpoint_id = ${endpoint.id}`;
    const late = await openSession(api_key);
    // Paid an hour from now, past its expiry, before the sweep saw it.
    await pay(late.id, 50_000_000n, "302", new Date(Date.now() + 3_600_000));
    expect(await events()).toEqual([
      ["created", "0.00"],
      ["expired", "0.00"],
      ["late_payment", "5.00"],
      ["paid", "5.00"],
    ]);
  });

  test("expiry creates a delivery", async () => {
    const { api_key } = await newMerchant();
    const endpoint = await register(api_key);
    const session = await openSession(api_key);
    await createPaymentRepository(db.sql()).expireSessions(STELLAR_TESTNET, new Date(Date.now() + 3_600_000));
    expect(await types(endpoint.id)).toEqual(["checkout_session.created", "checkout_session.expired"]);
    expect((await delivered(endpoint.id)).at(-1)!.data.id).toBe(session.id);
  });

  test("deleting an endpoint drops its pending deliveries and leaves the others", async () => {
    const { api_key } = await newMerchant();
    const gone = await register(api_key);
    const kept = await register(api_key, "https://example.org/");
    await openSession(api_key);
    expect(await types(gone.id)).toEqual(["checkout_session.created"]);

    expect((await call("DELETE", `/v1/webhook_endpoints/${gone.id}`, api_key)).status).toBe(200);
    expect(await types(gone.id)).toEqual([]);
    expect(await types(kept.id)).toEqual(["checkout_session.created"]);
  });

  test("expiry commits in batches, so a failure does not undo the earlier ones", async () => {
    const { api_key } = await newMerchant();
    const endpoint = await register(api_key);
    const sql = db.sql();
    // Sessions of the other tests are still open: close them so only these three are due.
    await sql`update checkout_sessions set status = 'expired' where status in ('created', 'pending', 'partially_paid')`;
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await openSession(api_key)).id);
    const statuses = async () => {
      const rows = await sql`select id, status from checkout_sessions where id in ${sql(ids)}`;
      return ids.map((id) => rows.find((r) => r.id === id)!.status);
    };
    const later = new Date(Date.now() + 3_600_000);
    const payments = createPaymentRepository(sql, { expiryBatchSize: 2 });

    // The last one to expire cannot be recorded.
    await sql.unsafe(`alter table session_events add constraint test_reject check (session_id <> '${ids[2]}' or to_status <> 'expired') not valid`);
    try {
      await expect(payments.expireSessions(STELLAR_TESTNET, later)).rejects.toThrow();
    } finally {
      await sql`alter table session_events drop constraint test_reject`;
    }
    expect(await statuses()).toEqual(["expired", "expired", "created"]);
    expect(await types(endpoint.id)).toHaveLength(5);

    expect(await payments.expireSessions(STELLAR_TESTNET, later)).toBe(1);
    expect(await statuses()).toEqual(["expired", "expired", "expired"]);
    expect(await types(endpoint.id)).toHaveLength(6);
  });

  test("one sweep expires more sessions than a batch holds", async () => {
    const { api_key } = await newMerchant();
    const sql = db.sql();
    await sql`update checkout_sessions set status = 'expired' where status in ('created', 'pending', 'partially_paid')`;
    for (let i = 0; i < 5; i++) await openSession(api_key);
    const payments = createPaymentRepository(sql, { expiryBatchSize: 2 });
    expect(await payments.expireSessions(STELLAR_TESTNET, new Date(Date.now() + 3_600_000))).toBe(5);
  });

  test("a rolled back status change leaves no delivery", async () => {
    const { api_key } = await newMerchant();
    const endpoint = await register(api_key);
    const session = await openSession(api_key);
    const sql = db.sql();
    // Fails the last step of the payment transaction, after its events and deliveries were written.
    await sql`alter table payouts add constraint test_reject check (false) not valid`;
    try {
      await expect(pay(session.id, 50_000_000n, "201")).rejects.toThrow();
    } finally {
      await sql`alter table payouts drop constraint test_reject`;
    }
    expect(await types(endpoint.id)).toEqual(["checkout_session.created"]);
  });
});
