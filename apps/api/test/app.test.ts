import { describe, expect, test } from "bun:test";
import { DomainError } from "@capipay/domain";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { ApiError, createApp, readJson, requireAdmin, requireApiKey, type AppEnv } from "../src/app";
import { hashApiKey } from "../src/auth";
import { fakeLimiter } from "./fakes";

const ADMIN = "s".repeat(32);
const KEY = `cpk_test_${"b".repeat(52)}`;

async function harness({ apiKeyLimiter = fakeLimiter(), lookups = [] as string[] } = {}) {
  const keyHash = await hashApiKey(KEY);
  const auth = {
    adminToken: ADMIN,
    apiKeyLimiter,
    findAccountIdByKeyHash: async (hash: string) => {
      lookups.push(hash);
      return hash === keyHash ? "acct_1" : null;
    },
  };
  const probe = new Hono<AppEnv>();
  probe.get("/key", requireApiKey(auth), (c) => c.json({ accountId: c.get("accountId") }));
  probe.post("/admin", requireAdmin(auth), (c) => c.json({ ok: true }));
  probe.post("/json", async (c) => c.json(await readJson(c, z.object({ name: z.string().min(1) }))));
  probe.get("/domain", () => {
    throw new DomainError("invalid_amount", "too small");
  });
  probe.get("/transition", () => {
    throw new DomainError("invalid_transition", "paid cannot become pending");
  });
  probe.get("/http", () => {
    throw new HTTPException(418, { message: "I am a teapot" });
  });
  probe.post("/limited", bodyLimit({ maxSize: 10 }), async (c) => c.json({ length: (await c.req.text()).length }));
  probe.get("/api", () => {
    throw new ApiError(409, "conflict", "already exists");
  });
  // As the photos of products, and as an answer passed on from a Durable Object.
  probe.get("/public", () => new Response("x", { headers: { "cache-control": "public, max-age=60" } }));
  probe.get("/raw", () => new Response("x"));
  probe.get("/boom", () => {
    throw new Error("secret detail");
  });
  return createApp((app) => app.route("/probe", probe));
}

const bearer = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });
const errorCode = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

test("GET /health answers ok", async () => {
  const res = await (await harness()).request("/health");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
});

test("an unknown route is a 404 in the error format", async () => {
  const res = await (await harness()).request("/nope");
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ error: { code: "not_found", message: "Route not found" } });
});

test("no answer is stored or read as another type, errors included", async () => {
  const app = await harness();
  const error = console.error;
  console.error = () => {};
  try {
    for (const path of ["/health", "/nope", "/probe/key", "/probe/api", "/probe/boom", "/probe/raw"]) {
      const { headers } = await app.request(path);
      expect([path, headers.get("cache-control"), headers.get("x-content-type-options")]).toEqual([path, "no-store", "nosniff"]);
    }
  } finally {
    console.error = error;
  }
});

test("a route that says how long its answer can be kept is respected", async () => {
  const { headers } = await (await harness()).request("/probe/public");
  expect([headers.get("cache-control"), headers.get("x-content-type-options")]).toEqual(["public, max-age=60", "nosniff"]);
});

describe("requireApiKey", () => {
  test("sets the account of a known key", async () => {
    const res = await (await harness()).request("/probe/key", bearer(KEY));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ accountId: "acct_1" });
  });

  const rejected: Array<[string, RequestInit]> = [
    ["no header", {}],
    ["an unknown key", bearer(`cpk_test_${"c".repeat(52)}`)],
    ["a malformed key", bearer("not-a-key")],
  ];
  for (const [name, init] of rejected) {
    test(`answers 401 for ${name}`, async () => {
      const res = await (await harness()).request("/probe/key", init);
      expect(res.status).toBe(401);
      expect(await errorCode(res)).toBe("unauthorized");
    });
  }

  const from = (ip: string | null, token: string) => ({
    headers: { authorization: `Bearer ${token}`, ...(ip === null ? {} : { "cf-connecting-ip": ip }) },
  });

  test("over the limit of its IP, a request is a 429 and the key is not looked up", async () => {
    const lookups: string[] = [];
    const app = await harness({ apiKeyLimiter: fakeLimiter(2), lookups });
    for (const letter of ["c", "d"]) {
      expect((await app.request("/probe/key", from("203.0.113.7", `cpk_test_${letter.repeat(52)}`))).status).toBe(401);
    }
    const limited = await app.request("/probe/key", from("203.0.113.7", KEY));
    expect(limited.status).toBe(429);
    expect(await errorCode(limited)).toBe("rate_limited");
    expect(lookups).toHaveLength(2);
    expect((await app.request("/probe/key", from("203.0.113.8", KEY))).status).toBe(200);
  });

  test("a missing or malformed key does not spend the limit", async () => {
    const apiKeyLimiter = fakeLimiter(1);
    const app = await harness({ apiKeyLimiter });
    await app.request("/probe/key");
    await app.request("/probe/key", from("203.0.113.7", "not-a-key"));
    expect(apiKeyLimiter.keys).toEqual([]);
  });

  test("requests with no IP header share one bucket", async () => {
    const app = await harness({ apiKeyLimiter: fakeLimiter(1) });
    expect((await app.request("/probe/key", from(null, KEY))).status).toBe(200);
    expect((await app.request("/probe/key", from(null, KEY))).status).toBe(429);
  });
});

describe("requireAdmin", () => {
  test("lets the admin token through", async () => {
    const res = await (await harness()).request("/probe/admin", { method: "POST", ...bearer(ADMIN) });
    expect(res.status).toBe(200);
  });

  test("answers 401 for a wrong token", async () => {
    const res = await (await harness()).request("/probe/admin", { method: "POST", ...bearer("x".repeat(32)) });
    expect(res.status).toBe(401);
  });

  test("answers 401 when no admin token is configured, whatever is sent", async () => {
    const auth = { adminToken: null, findAccountIdByKeyHash: async () => null };
    const app = createApp((root) => root.post("/admin", requireAdmin(auth), (c) => c.json({ ok: true })));
    const res = await app.request("/admin", { method: "POST", ...bearer(ADMIN) });
    expect(res.status).toBe(401);
  });
});

describe("errors", () => {
  test("readJson answers 400 for malformed JSON", async () => {
    const res = await (await harness()).request("/probe/json", { method: "POST", body: "{" });
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe("invalid_request");
  });

  test("readJson answers 400 for a body that fails the schema", async () => {
    const res = await (await harness()).request("/probe/json", { method: "POST", body: JSON.stringify({ name: "" }) });
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe("invalid_request");
  });

  test("readJson returns the parsed body", async () => {
    const res = await (await harness()).request("/probe/json", { method: "POST", body: JSON.stringify({ name: "x" }) });
    expect(await res.json()).toEqual({ name: "x" });
  });

  test("a DomainError becomes a 422 with its code", async () => {
    const res = await (await harness()).request("/probe/domain");
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: { code: "invalid_amount", message: "too small" } });
  });

  test("an invalid_transition becomes a 409 with its code", async () => {
    const res = await (await harness()).request("/probe/transition");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: { code: "invalid_transition", message: "paid cannot become pending" } });
  });

  test("a body over the limit is a 413 in the error format, not a 500", async () => {
    const res = await (await harness()).request("/probe/limited", { method: "POST", body: "x".repeat(50) });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: { code: "payload_too_large", message: "Payload Too Large" } });
  });

  test("a body within the limit still goes through", async () => {
    const res = await (await harness()).request("/probe/limited", { method: "POST", body: "hello" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ length: 5 });
  });

  test("any other HTTPException keeps its own status in the error format", async () => {
    const res = await (await harness()).request("/probe/http");
    expect(res.status).toBe(418);
    expect(await res.json()).toEqual({ error: { code: "http_error", message: "I am a teapot" } });
  });

  test("an ApiError keeps its status and code", async () => {
    const res = await (await harness()).request("/probe/api");
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: { code: "conflict", message: "already exists" } });
  });

  test("an unexpected error is a 500 that hides the detail", async () => {
    const original = console.error;
    console.error = () => {};
    try {
      const res = await (await harness()).request("/probe/boom");
      expect(res.status).toBe(500);
      const body = JSON.stringify(await res.json());
      expect(body).not.toContain("secret detail");
      expect(body).toContain("internal_error");
    } finally {
      console.error = original;
    }
  });
});
