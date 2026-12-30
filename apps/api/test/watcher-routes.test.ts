import { describe, expect, test } from "bun:test";
import type { Sql } from "postgres";
import { buildApp } from "../src/composition";
import type { AlarmNamespace, Config } from "../src/env";
import { fakeLimiter, RECEIVING } from "./fakes";

const ADMIN = "a".repeat(40);
/** The route never reaches the database: repositories only build query fragments when they are created. */
const noSql = (() => null) as unknown as Sql;

function app(answer = () => Response.json({ previous: "500", cursor: "100" }), bound = true) {
  const sent: Array<{ url: string; method: string | undefined; body: unknown }> = [];
  const watcher: AlarmNamespace = {
    idFromName: (name) => name,
    get: (id) => ({
      fetch: async (url, init) => {
        sent.push({ url: `${String(id)} ${url}`, method: init?.method, body: init?.body });
        return answer();
      },
    }),
  };
  const limiter = fakeLimiter();
  const config: Config = {
    databaseUrl: "unused",
    adminToken: ADMIN,
    receivingAccount: RECEIVING,
    openLinkLimiter: limiter,
    openIpLimiter: limiter,
    linkSessionLimiter: limiter,
    checkoutLimiter: limiter,
    apiKeyLimiter: limiter,
    signInLimiter: limiter,
    memberLimiter: limiter,
    photoLimiter: limiter,
    googleClientId: null,
    pinSecret: null,
    horizonUrl: "https://horizon.test",
    paymentWatcher: bound ? watcher : undefined,
  };
  const call = async (body: unknown, token?: string) =>
    await buildApp(config, noSql).request("/v1/watcher/cursor", {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
  return { sent, call };
}

describe("POST /v1/watcher/cursor", () => {
  test("needs the admin token", async () => {
    const a = app();
    expect((await a.call({ cursor: "100" })).status).toBe(401);
    expect(a.sent).toEqual([]);
  });

  test("passes the cursor to the testnet watcher and returns its answer", async () => {
    const a = app();
    const res = await a.call({ cursor: "100" }, ADMIN);
    expect([res.status, await res.json()]).toEqual([200, { previous: "500", cursor: "100" }]);
    expect(a.sent).toEqual([{ url: "testnet https://watcher/cursor", method: "POST", body: JSON.stringify({ cursor: "100" }) }]);
  });

  test("passes on the refusal of the watcher", async () => {
    const refusal = { error: { code: "cursor_ahead", message: "The cursor can only move back" } };
    const res = await app(() => Response.json(refusal, { status: 409 })).call({ cursor: "900" }, ADMIN);
    expect([res.status, await res.json()]).toEqual([409, refusal]);
  });

  test("says so when there is no watcher", async () => {
    const res = await app(undefined, false).call({ cursor: "100" }, ADMIN);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: { code: "watcher_unavailable" } });
  });

  test("rejects a cursor that is not a number", async () => {
    const a = app();
    expect((await a.call({ cursor: "now" }, ADMIN)).status).toBe(400);
    expect(a.sent).toEqual([]);
  });
});
