import { expect, test } from "bun:test";
import { useApi } from "./api";
import { hasDatabase } from "./db";

const api = useApi({ apiKey: 3 });

/** One route from each module that takes an API key, so a new module cannot leave the limit out unnoticed. */
const ROUTES = ["/v1/account", "/v1/payment_links", "/v1/webhook_endpoints", "/v1/checkout_sessions/cs_unknown", "/v1/api_keys"];

test.skipIf(!hasDatabase)("the routes that take an API key share one limit per IP", async () => {
  const { api_key } = await api.newAccount();
  const from = (path: string, ip: string) => api.call("GET", path, api_key, undefined, { "cf-connecting-ip": ip });

  for (const path of ROUTES.slice(0, 3)) expect((await from(path, "203.0.113.7")).status).toBe(200);
  for (const path of ROUTES) expect((await from(path, "203.0.113.7")).status).toBe(429);
  for (const path of ROUTES.slice(0, 3)) expect((await from(path, "203.0.113.8")).status).toBe(200);
});
