import type { Hono } from "hono";
import document from "../openapi.json";
import type { AppEnv } from "./app";

/** The description of the API. `bun run openapi` writes it from the code, and a test fails when it is out of date. */
export function mountOpenApiRoute(app: Hono<AppEnv>): void {
  const text = JSON.stringify(document);
  app.get("/v1/openapi.json", (c) =>
    c.body(text, 200, { "content-type": "application/json", "cache-control": "public, max-age=300", "access-control-allow-origin": "*" }),
  );
}
