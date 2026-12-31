import { MAX_WEBHOOK_ATTEMPTS, signWebhook, WEBHOOK_RETRY_DELAYS_MS, type WebhookQueue } from "@capipay/domain";
import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { resendDelivery } from "../scripts/resend-webhook";
import { deliverWebhook, dispatchWebhooks } from "../src/webhook-delivery";
import { createWebhookDeliveryRepository, MAX_IN_FLIGHT_PER_ENDPOINT } from "../src/webhook-delivery-repository";
import { createWebhookSender } from "../src/webhook-sender";
import { useApi } from "./api";
import { hasDatabase } from "./db";

describe.skipIf(!hasDatabase)("webhook delivery", () => {
  const { db, call, newMerchant } = useApi();

  interface Received {
    path: string;
    headers: Headers;
    body: string;
  }
  let received: Received[] = [];
  let answer: (path: string) => Response | Promise<Response> = () => new Response(null, { status: 204 });
  const server = hasDatabase
    ? Bun.serve({
        port: 0,
        async fetch(request) {
          const path = new URL(request.url).pathname;
          received.push({ path, headers: request.headers, body: await request.text() });
          return answer(path);
        },
      })
    : null;
  afterAll(() => server?.stop(true));

  // The registered URL is public https, as the rules require: only the network call is sent to the local server.
  const sender = createWebhookSender({
    timeoutMs: 200,
    fetch: (url, init) => fetch(new URL(new URL(url).pathname, server!.url), init),
  });
  const deliveries = () => createWebhookDeliveryRepository(db.sql());

  beforeEach(async () => {
    if (!hasDatabase) return;
    received = [];
    answer = () => new Response(null, { status: 204 });
    await db.sql()`delete from webhook_endpoints`;
  });

  async function register(apiKey: string, path: string): Promise<{ id: string; secret: string }> {
    const res = await call("POST", "/v1/webhook_endpoints", apiKey, { url: `https://merchant.example.com${path}` });
    expect(res.status).toBe(201);
    return res.body as { id: string; secret: string };
  }

  /** A merchant with one endpoint and one `created` event waiting for it. */
  async function waiting(path = "/hook") {
    const { api_key } = await newMerchant();
    const endpoint = await register(api_key, path);
    expect((await call("POST", "/v1/checkout_sessions", api_key, { amount: "5.00" })).status).toBe(201);
    return { api_key, endpoint };
  }

  const rows = () => db.sql()<{ id: string; status: string; attempts: number; wait_ms: number; payload: string }[]>`
    select id, status, attempts, payload, (extract(epoch from next_attempt_at - clock_timestamp()) * 1000)::float8 as wait_ms
    from webhook_deliveries order by created_at, id
  `;
  const attempts = () => db.sql()<{ response_status: number | null; error: string | null }[]>`
    select response_status, error from webhook_delivery_attempts order by id
  `;
  /** As if the delay had passed. */
  const makeDue = () => db.sql()`update webhook_deliveries set next_attempt_at = clock_timestamp(), queued_until = null`;

  /** What the dispatcher would put on the queue now. */
  async function dispatch(): Promise<string[]> {
    const sent: string[] = [];
    const queue: WebhookQueue = { enqueue: async (ids) => void sent.push(...ids) };
    await dispatchWebhooks({ deliveries: deliveries(), queue });
    return sent;
  }
  const deliver = (id: string) => deliverWebhook({ deliveries: deliveries(), sender }, id);

  test("a 2xx answer delivers it, signed, and it is not sent again", async () => {
    const { endpoint } = await waiting();
    const [id] = await dispatch();
    expect(await deliver(id!)).toBe("delivered");

    const [request] = received;
    const [row] = await rows();
    expect(request!.body).toBe(row!.payload);
    expect(request!.headers.get("webhook-id")).toBe(row!.id);
    expect(request!.headers.get("content-type")).toBe("application/json");
    const timestamp = Number(request!.headers.get("webhook-timestamp"));
    expect(request!.headers.get("webhook-signature")).toBe(await signWebhook(endpoint.secret, row!.id, timestamp, row!.payload));

    expect(row).toMatchObject({ status: "delivered", attempts: 1 });
    expect([...(await attempts())]).toEqual([{ response_status: 204, error: null }]);
    await makeDue();
    expect(await dispatch()).toEqual([]);
    expect(await deliver(id!)).toBe("skipped");
    expect(received).toHaveLength(1);
  });

  test("a failure is retried after a growing delay with the same ID, then marked failed", async () => {
    await waiting();
    answer = () => new Response("no", { status: 500 });
    const [id] = await dispatch();
    for (let n = 1; n <= MAX_WEBHOOK_ATTEMPTS; n++) {
      expect(await deliver(id!)).toBe(n === MAX_WEBHOOK_ATTEMPTS ? "failed" : "pending");
      const [row] = await rows();
      expect(row!.attempts).toBe(n);
      const delay = WEBHOOK_RETRY_DELAYS_MS[n - 1];
      if (delay !== undefined) {
        expect(row!.wait_ms).toBeGreaterThan(delay - 5_000);
        expect(row!.wait_ms).toBeLessThanOrEqual(delay);
        // Not due yet: neither the dispatcher nor a repeated message sends it early.
        expect(await dispatch()).toEqual([]);
        expect(await deliver(id!)).toBe("skipped");
        await makeDue();
      }
    }
    expect((await rows())[0]).toMatchObject({ status: "failed" });
    expect(new Set(received.map((r) => r.headers.get("webhook-id")))).toEqual(new Set([id!]));
    expect(received).toHaveLength(MAX_WEBHOOK_ATTEMPTS);
    expect(await attempts()).toHaveLength(MAX_WEBHOOK_ATTEMPTS);
    await makeDue();
    expect(await dispatch()).toEqual([]);
  });

  test("a timeout is retried", async () => {
    await waiting();
    answer = () => new Promise((resolve) => setTimeout(() => resolve(new Response(null)), 1_000));
    const [id] = await dispatch();
    expect(await deliver(id!)).toBe("pending");
    expect([...(await attempts())]).toEqual([{ response_status: null, error: "timeout" }]);
  });

  test("a redirect is not followed", async () => {
    await waiting();
    answer = (path) => (path === "/hook" ? Response.redirect(new URL("/elsewhere", server!.url).href, 302) : new Response(null));
    const [id] = await dispatch();
    expect(await deliver(id!)).toBe("pending");
    expect(received.map((r) => r.path)).toEqual(["/hook"]);
    expect([...(await attempts())]).toEqual([{ response_status: 302, error: null }]);
  });

  test("the answer's body is never read", async () => {
    let cancelled = false;
    const body = new ReadableStream(
      {
        pull: () => {
          throw new Error("the body was read");
        },
        cancel: () => void (cancelled = true),
      },
      { highWaterMark: 0 },
    );
    const send = createWebhookSender({ fetch: async () => new Response(body, { status: 200 }) });
    const request = { messageId: "msg_1", url: "https://example.com/", secret: "whsec_AAAA", payload: "{}" };
    expect(await send.send(request)).toEqual({ responseStatus: 200, error: null });
    expect(cancelled).toBe(true);
  });

  test("a URL that breaks the rules is not called", async () => {
    await waiting();
    await db.sql()`update webhook_endpoints set url = 'https://127.0.0.1/hook'`;
    const [id] = await dispatch();
    expect(await deliver(id!)).toBe("pending");
    expect(received).toEqual([]);
    expect([...(await attempts())]).toEqual([{ response_status: null, error: "invalid_url" }]);
  });

  test("an endpoint on CapiPay's own host is not called", async () => {
    await waiting();
    await db.sql()`update webhook_endpoints set url = 'https://preview.capipay-testnet.pages.dev./hook'`;
    const [id] = await dispatch();
    expect(await deliver(id!)).toBe("pending");
    expect(received).toEqual([]);
    expect([...(await attempts())]).toEqual([{ response_status: null, error: "invalid_url" }]);
  });

  test("a message that arrives twice at once is sent once", async () => {
    await waiting();
    const [id] = await dispatch();
    const results = await Promise.all([deliver(id!), deliver(id!)]);
    expect(results.sort()).toEqual(["delivered", "skipped"]);
    expect(received).toHaveLength(1);
  });

  test("an attempt that another one has replaced records nothing", async () => {
    await waiting();
    const [id] = await dispatch();
    const repository = deliveries();
    const late = (await repository.claim(id!))!;
    // As if its lease had ended: the delivery is claimed and answered again.
    await db.sql()`update webhook_deliveries set claimed_until = clock_timestamp()`;
    const newer = (await repository.claim(id!))!;
    expect(await repository.record(newer, { responseStatus: 500, error: null }, { status: "pending", delayMs: 60_000 }, 1)).toBe(true);

    expect(await repository.record(late, { responseStatus: 204, error: null }, { status: "delivered" }, 1)).toBe(false);
    expect((await rows())[0]).toMatchObject({ status: "pending", attempts: 1 });
    expect([...(await attempts())]).toEqual([{ response_status: 500, error: null }]);
  });

  test("a queued delivery is not queued again until its lease ends, and is after a lost message", async () => {
    await waiting();
    const [id] = await dispatch();
    expect(await dispatch()).toEqual([]);
    await db.sql()`update webhook_deliveries set queued_until = clock_timestamp()`;
    expect(await dispatch()).toEqual([id!]);
  });

  test("a queue that fails leaves the delivery to be queued later", async () => {
    await waiting();
    const queue: WebhookQueue = { enqueue: () => Promise.reject(new Error("queue down")) };
    await expect(dispatchWebhooks({ deliveries: deliveries(), queue })).rejects.toThrow("queue down");
    await db.sql()`update webhook_deliveries set queued_until = clock_timestamp()`;
    expect(await dispatch()).toHaveLength(1);
  });

  test("one endpoint's backlog does not hold the places of another's", async () => {
    const slow = await waiting("/slow");
    for (let i = 0; i < MAX_IN_FLIGHT_PER_ENDPOINT * 2; i++) {
      await call("POST", "/v1/checkout_sessions", slow.api_key, { amount: "5.00" });
    }
    const other = await waiting("/fast");
    const endpointOf = async (ids: string[]) =>
      (await db.sql()<{ endpoint_id: string }[]>`select endpoint_id from webhook_deliveries where id in ${db.sql()(ids)}`).map((r) => r.endpoint_id);

    const first = await endpointOf(await dispatch());
    expect(first.filter((id) => id === slow.endpoint.id)).toHaveLength(MAX_IN_FLIGHT_PER_ENDPOINT);
    expect(first.filter((id) => id === other.endpoint.id)).toHaveLength(1);
    // The slow one has no free place until an answer comes back.
    expect(await dispatch()).toEqual([]);
  });

  test("a slow endpoint does not hold up another one's delivery", async () => {
    await waiting("/slow");
    await waiting("/fast");
    answer = (path) => (path === "/slow" ? new Promise((resolve) => setTimeout(() => resolve(new Response(null)), 1_000)) : new Response(null));
    const done: string[] = [];
    await Promise.all((await dispatch()).map(async (id) => done.push(await deliver(id))));
    expect(done).toEqual(["delivered", "pending"]);
  });

  test("the signing secret is never logged", async () => {
    const { endpoint } = await waiting();
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((name) => spyOn(console, name));
    try {
      answer = () => new Response(null, { status: 500 });
      const [id] = await dispatch();
      await deliver(id!);
      const failing = createWebhookSender({ fetch: () => Promise.reject(new Error(`boom ${endpoint.secret}`)) });
      await makeDue();
      await deliverWebhook({ deliveries: deliveries(), sender: failing }, id!);
      const printed = logs.flatMap((spy) => spy.mock.calls.flat().map(String)).join("\n");
      expect(printed).not.toContain(endpoint.secret.slice("whsec_".length));
    } finally {
      for (const spy of logs) spy.mockRestore();
    }
    expect(JSON.stringify(await attempts())).not.toContain(endpoint.secret);
  });

  test("the merchant reads each attempt of its own deliveries, newest first", async () => {
    const { api_key, endpoint } = await waiting();
    const path = `/v1/webhook_endpoints/${endpoint.id}/deliveries`;
    answer = () => new Response(null, { status: 500 });
    const [id] = await dispatch();
    await deliver(id!);
    await makeDue();
    answer = () => new Response(null);
    await deliver(id!);
    await call("POST", "/v1/checkout_sessions", api_key, { amount: "5.00" });

    const res = await call("GET", path, api_key);
    expect(res.status).toBe(200);
    const [newest, oldest] = res.body.data;
    expect(newest).toMatchObject({ status: "pending", type: "checkout_session.created", attempts: [] });
    expect(newest.next_attempt_at).toEqual(expect.any(String));
    expect(oldest).toMatchObject({ id, status: "delivered", next_attempt_at: null });
    expect(oldest.session_id).toStartWith("cs_");
    expect(oldest.attempts).toEqual([
      { attempted_at: expect.any(String), response_status: 500, error: null, duration_ms: expect.any(Number) },
      { attempted_at: expect.any(String), response_status: 200, error: null, duration_ms: expect.any(Number) },
    ]);
    expect(JSON.stringify(res.body)).not.toContain(endpoint.secret);

    const other = await newMerchant();
    expect((await call("GET", path, other.api_key)).status).toBe(404);
    expect((await call("GET", "/v1/webhook_endpoints/we_none/deliveries", api_key)).status).toBe(404);
    expect((await call("GET", path)).status).toBe(401);
  });

  test("a delivery can be sent again with the same ID and keeps its history", async () => {
    await waiting();
    const [id] = await dispatch();
    await deliver(id!);
    expect(await resendDelivery(db.sql(), id!)).toBe("due");
    expect((await rows())[0]).toMatchObject({ status: "pending", attempts: 0 });
    expect(await dispatch()).toEqual([id!]);
    expect(await deliver(id!)).toBe("delivered");
    expect(received.map((r) => r.headers.get("webhook-id"))).toEqual([id!, id!]);
    expect(await attempts()).toHaveLength(2);
    expect(await resendDelivery(db.sql(), "msg_none")).toBe("not_found");
  });

  test("a delivery is not sent again while an attempt is in flight, so that attempt is recorded", async () => {
    await waiting();
    const [id] = await dispatch();
    let resent: string | undefined;
    answer = async () => {
      resent = await resendDelivery(db.sql(), id!);
      return new Response(null);
    };
    expect(await deliver(id!)).toBe("delivered");
    expect(resent).toBe("in_flight");
    expect((await rows())[0]).toMatchObject({ status: "delivered", attempts: 1 });
    expect(await attempts()).toHaveLength(1);
  });

  test("an attempt that outlives its claim does not overwrite a delivery sent again", async () => {
    await waiting();
    const [id] = await dispatch();
    const repository = deliveries();
    const late = (await repository.claim(id!))!;
    await db.sql()`update webhook_deliveries set claimed_until = clock_timestamp()`;
    expect(await resendDelivery(db.sql(), id!)).toBe("due");

    expect(await repository.record(late, { responseStatus: 204, error: null }, { status: "delivered" }, 1)).toBe(false);
    expect((await rows())[0]).toMatchObject({ status: "pending", attempts: 0 });
    expect(await attempts()).toHaveLength(0);
    expect(await dispatch()).toEqual([id!]);
  });

  test("an endpoint deleted while its webhook is in flight records nothing", async () => {
    const { api_key, endpoint } = await waiting();
    answer = async () => {
      await call("DELETE", `/v1/webhook_endpoints/${endpoint.id}`, api_key);
      return new Response(null);
    };
    const [id] = await dispatch();
    expect(await deliver(id!)).toBe("skipped");
    expect(await attempts()).toHaveLength(0);
  });
});
