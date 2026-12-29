import { describe, expect, test } from "bun:test";
import type { Sql } from "postgres";
import { buildApp } from "../src/composition";
import type { AlarmNamespace, Config } from "../src/env";
import { fakeLimiter, RECEIVING } from "./fakes";

const ADMIN = "a".repeat(40);
/** The route never reaches the database: repositories only build query fragments when they are created. */
const noSql = (() => null) as unknown as Sql;

function app() {
  const sent: Array<{ url: string; method: string | undefined; body: unknown }> = [];
  const watcher: AlarmNamespace = {
    idFromName: (name) => name,
    get: (id) => ({
      fetch: async (url, init) => {
        sent.push({ url: `${String(id)} ${url}`, method: init?.method, body: init?.body });
        return Response.json({ previous: "500", cursor: "100" });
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
    horizonUrl: "https://horizon.test",
    paymentWatcher: watcher,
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

  test("rejects a cursor that is not a number", async () => {
    const a = app();
    expect((await a.call({ cursor: "now" }, ADMIN)).status).toBe(400);
    expect(a.sent).toEqual([]);
  });
});
