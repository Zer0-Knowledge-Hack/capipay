import { expect, test } from "bun:test";
import worker from "../worker/index";

test("serves only the part of the API that the page uses", async () => {
  const seen: string[] = [];
  const env = { API: { fetch: async (request: Request) => (seen.push(new URL(request.url).pathname), new Response("api")) } };
  const get = async (path: string) => (await worker.fetch(new Request(`https://app.example${path}`), env)).status;
  const served = [
    "/v1/auth/me",
    "/v1/members",
    "/v1/account/payout_address",
    "/v1/stores",
    "/v1/payment_links/plink_1",
    "/v1/products",
    "/v1/reports",
    "/v1/sales/export",
    "/v1/brand/join",
    "/v1/public/product_photos/photo_1",
    "/v1/checkout_sessions",
  ];
  for (const path of served) expect(await get(path)).toBe(200);
  for (const path of [
    "/v1/accounts",
    "/v1/account/../accounts",
    "/v1/public/x",
    "/v1/public/shops/store_1",
    "/v1/webhook_endpoints",
    "/v1/storesx",
    "/x",
  ]) {
    expect(await get(path)).toBe(404);
  }
  expect(seen).toEqual(served);
});
