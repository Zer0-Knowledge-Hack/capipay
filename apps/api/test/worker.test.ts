import { describe, expect, test } from "bun:test";
import worker from "../src/index";
import { hasDatabase } from "./db";
import { fakeLimiter, RECEIVING } from "./fakes";

function context() {
  const pending: Promise<unknown>[] = [];
  return {
    ctx: { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException: () => {}, props: {} },
    settled: () => Promise.all(pending),
  };
}

test("answers a JSON 500 when the database URL is missing", async () => {
  const original = console.error;
  console.error = () => {};
  try {
    const { ctx } = context();
    const res = await worker.fetch(new Request("http://api.test/health"), {}, ctx);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: { code: "internal_error", message: "Something went wrong" } });
    expect([res.headers.get("cache-control"), res.headers.get("x-content-type-options")]).toEqual(["no-store", "nosniff"]);
  } finally {
    console.error = original;
  }
});

describe.skipIf(!hasDatabase)("with a database", () => {
  test("serves a request and closes its database client afterwards", async () => {
    const { ctx, settled } = context();
    const env = {
      DATABASE_URL: process.env.TEST_DATABASE_URL!,
      RECEIVING_ACCOUNT: RECEIVING,
      OPEN_LINK_LIMITER: fakeLimiter(),
      CHECKOUT_LIMITER: fakeLimiter(),
      OPEN_IP_LIMITER: fakeLimiter(),
      LINK_SESSION_LIMITER: fakeLimiter(),
      API_KEY_LIMITER: fakeLimiter(),
      SIGN_IN_LIMITER: fakeLimiter(),
      MEMBER_LIMITER: fakeLimiter(),
      PHOTO_LIMITER: fakeLimiter(),
    };
    const res = await worker.fetch(new Request("http://api.test/v1/account"), env, ctx);
    expect(res.status).toBe(401);
    await settled();
  });
});

test("the cron ensures the single watcher is running", async () => {
  const calls: string[] = [];
  const namespace = {
    idFromName: (name: string) => `id:${name}`,
    get: (id: unknown) => ({
      fetch: async (url: string) => (calls.push(`${String(id)} ${url}`), Response.json({ ok: true })),
    }),
  };
  await worker.scheduled({}, { PAYMENT_WATCHER: namespace });
  expect(calls).toEqual(["id:testnet https://watcher/ensure"]);
});

test("the cron fails loudly without the watcher binding", async () => {
  await expect(worker.scheduled({}, {})).rejects.toThrow(/PAYMENT_WATCHER/);
});
