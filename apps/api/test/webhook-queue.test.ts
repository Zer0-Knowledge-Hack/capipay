import { describe, expect, spyOn, test } from "bun:test";
import worker from "../src/index";
import { WebhookDispatcher } from "../src/webhook-dispatcher";
import { consumeWebhookBatch, createWebhookQueue } from "../src/webhook-queue";
import { useApi } from "./api";
import { hasDatabase } from "./db";
import { fakeLimiter, RECEIVING } from "./fakes";

function message(body: unknown) {
  const m = { body, acked: false, ack: () => void (m.acked = true) };
  return m;
}

function storage() {
  const values = new Map<string, unknown>();
  const state = { alarm: null as number | null };
  return {
    state,
    storage: {
      get: async (key: string) => values.get(key),
      put: async (key: string, value: unknown) => void values.set(key, value),
      getAlarm: async () => state.alarm,
      setAlarm: async (at: number) => void (state.alarm = at),
    },
  };
}

test("the queue adapter sends one message per delivery", async () => {
  const sent: { body: string }[][] = [];
  await createWebhookQueue({ sendBatch: async (messages) => void sent.push([...messages]) }).enqueue(["msg_1", "msg_2"]);
  expect(sent).toEqual([[{ body: "msg_1" }, { body: "msg_2" }]]);
});

test("the consumer acknowledges each message when it ends, without waiting for the others", async () => {
  let release!: () => void;
  const slow = message("slow");
  const failing = message("failing");
  const junk = message(42);
  const fast = message("fast");
  const error = spyOn(console, "error").mockImplementation(() => {});
  try {
    const batch = consumeWebhookBatch({ messages: [slow, failing, junk, fast] }, async (id) => {
      if (id === "slow") await new Promise<void>((resolve) => (release = resolve));
      if (id === "failing") throw new Error("database down");
    });
    await Bun.sleep(5);
    expect([slow.acked, failing.acked, junk.acked, fast.acked]).toEqual([false, true, true, true]);
    release();
    await batch;
    expect(slow.acked).toBe(true);
    // The database keeps the delivery pending, so the dispatcher queues it again.
    expect(error.mock.calls.flat().join(" ")).toContain("failing");
  } finally {
    error.mockRestore();
  }
});

describe("WebhookDispatcher", () => {
  const env = { WEBHOOK_QUEUE: { sendBatch: async () => {} } };

  test("waits longer while nothing is due, runs sooner with due deliveries, and backs off when it fails", async () => {
    const { state, storage: s } = storage();
    let next: () => Promise<number> = async () => 0;
    const dispatcher = new WebhookDispatcher({ storage: s }, env, { tick: () => next(), now: () => 0 });
    expect((await dispatcher.fetch(new Request("https://dispatcher/ensure"))).status).toBe(200);
    expect(state.alarm).toBe(0);

    await dispatcher.alarm();
    expect(state.alarm).toBe(15_000);
    next = async () => 1;
    await dispatcher.alarm();
    expect(state.alarm).toBe(5_000);
    next = async () => 100;
    await dispatcher.alarm();
    expect(state.alarm).toBe(250);
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      next = () => Promise.reject(new Error("down"));
      await dispatcher.alarm();
      expect(state.alarm).toBe(10_000);
      await dispatcher.alarm();
      expect(state.alarm).toBe(20_000);
    } finally {
      error.mockRestore();
    }
  });

  test("the cron starts it when the queue is bound", async () => {
    const calls: string[] = [];
    const namespace = {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async (url: string) => (calls.push(url), Response.json({ ok: true })) }),
    };
    await worker.scheduled({}, { ...env, PAYMENT_WATCHER: namespace, WEBHOOK_DISPATCHER: namespace });
    expect(calls.sort()).toEqual(["https://dispatcher/ensure", "https://watcher/ensure"]);
    await expect(worker.scheduled({}, { ...env, PAYMENT_WATCHER: namespace })).rejects.toThrow(/WEBHOOK_DISPATCHER/);
  });
});

describe.skipIf(!hasDatabase)("the Worker's queue consumer", () => {
  const { db, call, newMerchant } = useApi();

  test("sends a queued delivery and records the attempt", async () => {
    const { api_key } = await newMerchant();
    await call("POST", "/v1/webhook_endpoints", api_key, { url: "https://merchant.example.com/" });
    await call("POST", "/v1/checkout_sessions", api_key, { amount: "5.00" });
    // A URL the rules reject, so the real sender records an attempt without any network call.
    await db.sql()`update webhook_endpoints set url = 'https://127.0.0.1/'`;
    const [{ id }] = await db.sql()<[{ id: string }]>`select id from webhook_deliveries`;
    const [{ schema }] = await db.sql()<[{ schema: string }]>`select current_schema() as schema`;
    const url = new URL(process.env.TEST_DATABASE_URL!);
    url.searchParams.set("search_path", schema);

    const queued = message(id);
    await worker.queue(
      { messages: [queued] },
      {
        DATABASE_URL: url.href,
        RECEIVING_ACCOUNT: RECEIVING,
        OPEN_LINK_LIMITER: fakeLimiter(),
        CHECKOUT_LIMITER: fakeLimiter(),
        OPEN_IP_LIMITER: fakeLimiter(),
        LINK_SESSION_LIMITER: fakeLimiter(),
        API_KEY_LIMITER: fakeLimiter(),
        SIGN_IN_LIMITER: fakeLimiter(),
        MEMBER_LIMITER: fakeLimiter(),
        PHOTO_LIMITER: fakeLimiter(),
      },
    );
    expect(queued.acked).toBe(true);
    expect([...(await db.sql()`select error from webhook_delivery_attempts`)]).toEqual([{ error: "invalid_url" }]);
  });
});
