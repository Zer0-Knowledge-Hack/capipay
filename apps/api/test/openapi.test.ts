import { describe, expect, test } from "bun:test";
import { Validator } from "@seriousme/openapi-schema-validator";
import { openApiDocument, openApiText } from "../openapi/document";
import { LEFT_OUT, OPERATIONS, RATE_LIMITS } from "../openapi/operations";
import { buildApp } from "../src/composition";
import type { Config } from "../src/env";

const file = (name: string) => Bun.file(new URL(`../${name}`, import.meta.url));

// Mounting the routes needs neither the limiters nor a database.
const app = buildApp({ googleClientId: null, pinSecret: null, photoLimiter: {} } as unknown as Config, (() => {}) as never);

describe("the OpenAPI document", () => {
  test("is a valid OpenAPI 3.1 document", async () => {
    const validator = new Validator();
    const result = await validator.validate(openApiDocument());
    expect(result.errors ?? []).toEqual([]);
    expect(validator.version).toBe("3.1");
  });

  test("describes every route, or says why it leaves it out", () => {
    const routes = [...new Set(app.routes.filter((r) => r.method !== "ALL").map((r) => `${r.method} ${r.path}`))];
    const known = [...OPERATIONS.map((o) => `${o.method.toUpperCase()} ${o.path}`), ...Object.keys(LEFT_OUT)];
    expect(routes.sort()).toEqual(known.sort());
  });

  test("is up to date in openapi.json: run `bun run openapi` if not", async () => {
    expect((await file("openapi.json").text()) === openApiText()).toBe(true);
  });

  test("has the rate limits of the Worker", async () => {
    const config = Bun.JSONC.parse(await file("wrangler.jsonc").text()) as {
      ratelimits: { name: string; simple: { limit: number; period: number } }[];
    };
    const used = config.ratelimits.filter(({ name }) => name in RATE_LIMITS).map(({ name, simple }) => [name, simple]);
    expect(Object.fromEntries(used)).toEqual(
      Object.fromEntries(Object.entries(RATE_LIMITS).map(([name, { limit }]) => [name, { limit, period: 60 }])),
    );
  });

  test("has the limits of the numbers and carts that the API checks after reading the body", () => {
    type Schema = {
      type?: string;
      minimum?: number;
      maximum?: number;
      minItems?: number;
      maxItems?: number;
      properties: Record<string, Schema>;
      items: Schema;
    };
    type Operation = { requestBody: { content: Record<string, { schema: Schema }> } };
    const paths = openApiDocument().paths as Record<string, Record<string, Operation>>;
    const body = (method: string, path: string) => paths[path]![method]!.requestBody.content["application/json"]!.schema.properties;

    for (const path of ["/v1/checkout_sessions", "/v1/public/shops/{id}/sessions"]) {
      const { items } = body("post", path);
      expect(items).toMatchObject({ minItems: 1, maxItems: 50 });
      expect(items!.items.properties.quantity).toMatchObject({ type: "integer", minimum: 1, maximum: 99 });
    }
    for (const [method, path] of [
      ["post", "/v1/products"],
      ["put", "/v1/products/{id}"],
    ] as const) {
      expect(body(method, path).discount_percent).toMatchObject({ type: "integer", minimum: 0, maximum: 90 });
    }
    for (const path of ["/v1/checkout_sessions", "/v1/payment_links"]) {
      expect(body("post", path).session_ttl_seconds).toMatchObject({ type: "integer", minimum: 300, maximum: 86_400 });
    }
  });

  test("names each operation once", () => {
    const ids = Object.values(openApiDocument().paths as Record<string, Record<string, { operationId: string }>>).flatMap((path) =>
      Object.values(path).map((o) => o.operationId),
    );
    expect(new Set(ids).size).toBe(OPERATIONS.length);
  });

  test("is served without credentials", async () => {
    const res = await app.request("/v1/openapi.json");
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(await res.json()).toEqual(openApiDocument());
  });
});
