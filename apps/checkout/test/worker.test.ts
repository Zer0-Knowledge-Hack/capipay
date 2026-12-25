import { expect, test } from "bun:test";
import worker from "../worker/index";

const env = () => {
  const seen: Request[] = [];
  return { seen, API: { fetch: async (request: Request) => (seen.push(request), new Response("api")) } };
};

test("only the public API is reachable through the checkout", async () => {
  const e = env();
  const get = (path: string) => worker.fetch(new Request(`https://pay.example${path}`, { headers: { "cf-connecting-ip": "1.2.3.4" } }), e);
  expect(await (await get("/v1/public/checkout_sessions/cs_1")).text()).toBe("api");
  // The API limits requests by this address.
  expect(e.seen[0]!.headers.get("cf-connecting-ip")).toBe("1.2.3.4");
  for (const path of ["/v1/accounts", "/v1/public", "/v1/public/../accounts", "/v1/public/%2e%2e/accounts", "/other"]) {
    expect((await get(path)).status).toBe(404);
  }
  expect(e.seen).toHaveLength(1);
});
