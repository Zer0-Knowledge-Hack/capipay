import { describe, expect, test } from "bun:test";
import { createApi } from "../src/api";
import { INSTRUCTIONS, LINK_ID, NOW, session, SESSION_ID } from "./fixtures";

const answering = (status: number, body: unknown, headers: Record<string, string> = {}) => {
  const requests: string[] = [];
  const api = createApi(
    async (url, init) => {
      requests.push(`${init?.method ?? "GET"} ${url}`);
      return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });
    },
    () => NOW,
  );
  return { api, requests };
};

describe("api", () => {
  test("opens a link and reads a session from the page's own origin", async () => {
    const { api, requests } = answering(200, session());
    expect(await api.openLink(LINK_ID)).toEqual(session());
    expect(await api.getSession(SESSION_ID)).toEqual(session());
    expect(requests).toEqual([`POST /v1/public/payment_links/${LINK_ID}/sessions`, `GET /v1/public/checkout_sessions/${SESSION_ID}`]);
  });

  for (const [status, reason] of [
    [404, "not_found"],
    [410, "link_inactive"],
    [429, "rate_limited"],
    [500, "unavailable"],
  ] as const) {
    test(`a ${status} is ${reason}`, async () => {
      await expect(answering(status, { error: {} }).api.openLink(LINK_ID)).rejects.toMatchObject({ reason });
    });
  }

  test("the code of the API says why a cart was refused", async () => {
    for (const [code, reason] of [
      ["price_changed", "price_changed"],
      ["item_unavailable", "out_of_stock"],
      ["out_of_stock", "out_of_stock"],
      ["x", "unavailable"],
    ] as const) {
      await expect(answering(422, { error: { code } }).api.buy("store_a", [], "1.00", "key")).rejects.toMatchObject({ reason });
    }
  });

  test("a shop needs a store and prices to be shown", async () => {
    const store = { id: "store_a", name: "Centro", business: "Cafe Lima", country: null };
    const shop = { store, products: [{ variants: [{ id: "v", price: "1.00", list_price: "1.00" }] }] };
    expect(await answering(200, shop).api.getShop("store_a")).toEqual(shop as never);
    for (const bad of [null, {}, { store }, { store, products: [{}] }, { store, products: [{ variants: [{ id: "v" }] }] }]) {
      await expect(answering(200, bad).api.getShop("store_a")).rejects.toMatchObject({ reason: "unavailable" });
    }
  });

  test("a broken connection or an answer that is not a session is unavailable", async () => {
    const offline = createApi(
      async () => {
        throw new TypeError("offline");
      },
      () => NOW,
    );
    await expect(offline.getSession(SESSION_ID)).rejects.toMatchObject({ reason: "unavailable" });
    const bad = [
      "<html>",
      null,
      { ...session(), status: "unknown" },
      { ...session(), expires_at: "soon" },
      { ...session(), instructions: { ...INSTRUCTIONS, memo: undefined } },
      { ...session(), instructions: { ...INSTRUCTIONS, asset_issuer: undefined } },
      { ...session(), instructions: { ...INSTRUCTIONS, muxed_destination: undefined } },
      { ...session(), instructions: { ...INSTRUCTIONS, sep7_uri: "https://example.com" } },
    ];
    for (const body of bad) await expect(answering(200, body).api.getSession(SESSION_ID)).rejects.toMatchObject({ reason: "unavailable" });
  });

  test("the server's clock is used, so a wrong clock on the phone does not hide the payment", async () => {
    const { api } = answering(200, session(), { date: new Date(NOW - 3_600_000).toUTCString() });
    expect(api.now()).toBe(NOW);
    await api.getSession(SESSION_ID);
    expect(api.now()).toBe(NOW - 3_600_000);
  });

  test("a difference that only comes from the header's whole seconds is ignored", async () => {
    const { api } = answering(200, session(), { date: new Date(NOW - 1000).toUTCString() });
    await api.getSession(SESSION_ID);
    expect(api.now()).toBe(NOW);
  });
});
