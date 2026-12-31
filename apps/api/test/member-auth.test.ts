import { describe, expect, test } from "bun:test";
import { ADDRESS, useApi, type Json } from "./api";
import { hasDatabase } from "./db";
import { fakeGoogle } from "./google-keys";

const google = await fakeGoogle();
const api = useApi({ googleKeys: async () => [google.publicKey] });
const SAME = { "sec-fetch-site": "same-origin" };

const cookieOf = (headers: Headers, name: string) => headers.getSetCookie().find((c) => c.startsWith(`__Host-${name}=`)) ?? "";
const pair = (cookie: string) => cookie.split(";")[0]!;

/** What the page does: asks for a nonce, then sends what Google returned. */
async function signIn(claims: Json, body: Json = {}, headers: Record<string, string> = SAME) {
  const start = await api.call("POST", "/v1/auth/google/start", undefined, undefined, SAME);
  const nonce = cookieOf(start.headers, "capipay_nonce");
  const credential = await google.credential({ nonce: start.body.nonce, ...claims });
  const res = await api.call("POST", "/v1/auth/google", undefined, { credential, ...body }, { ...headers, cookie: pair(nonce) });
  return { ...res, start, cookie: pair(cookieOf(res.headers, "capipay_session")), rawCookie: cookieOf(res.headers, "capipay_session") };
}

const as = (cookie: string, method: string, path: string, body?: unknown, headers: Record<string, string> = SAME) =>
  api.call(method, path, undefined, body, { ...headers, cookie });

describe.skipIf(!hasDatabase)("signing in with Google", () => {
  test("a new person names the business and becomes its owner", async () => {
    const unknown = await signIn({ sub: "new-1" });
    expect([unknown.status, unknown.body.error.code]).toEqual([404, "sign_up_required"]);
    expect(unknown.cookie).toBe("");

    const res = await signIn({ sub: "new-1", email: "new1@example.com" }, { business_name: "  Cafe Lima " });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ member: { name: "Ana Lima", email: "new1@example.com", role: "owner" }, account: { name: "Cafe Lima" } });
    for (const part of ["HttpOnly", "Secure", "SameSite=Strict", "Path=/"]) expect(res.rawCookie).toContain(part);

    const me = await as(res.cookie, "GET", "/v1/auth/me");
    expect([me.status, me.body]).toEqual([200, res.body]);
  });

  test("the same person comes back to the same account, and a new email or name is updated", async () => {
    const first = await signIn({ sub: "back-1" }, { business_name: "Uno" });
    const again = await signIn({ sub: "back-1", email: "other@example.com", name: "Ana Paz" }, { business_name: "Dos" });
    expect(again.body.member).toMatchObject({ id: first.body.member.id, email: "other@example.com", name: "Ana Paz" });
    expect([again.status, again.body.account]).toEqual([200, first.body.account]);
    expect(again.cookie).not.toBe(first.cookie);
  });

  test("two sign-ups at once make one account", async () => {
    const both = await Promise.all([1, 2].map(() => signIn({ sub: "race-1" }, { business_name: "Race" })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(both[0]!.body.account.id).toBe(both[1]!.body.account.id);
    const [row] = await api.db.sql()`select count(*)::int as n from accounts where name = 'Race'`;
    expect(row!.n).toBe(1);
  });

  test("refuses a credential for another nonce, one without its cookie, and an empty business name", async () => {
    expect((await signIn({ sub: "x", nonce: "other" }, { business_name: "X" })).status).toBe(401);
    const credential = await google.credential({ nonce: "n" });
    expect((await api.call("POST", "/v1/auth/google", undefined, { credential }, SAME)).status).toBe(401);
    expect((await signIn({ sub: "x" }, { business_name: "   " })).status).toBe(400);
  });

  test("refuses to start or sign in from another site", async () => {
    for (const site of ["cross-site", "same-site", "none"]) {
      expect((await signIn({ sub: "x" }, { business_name: "X" }, { "sec-fetch-site": site })).status).toBe(403);
    }
    expect((await signIn({ sub: "x" }, { business_name: "X" }, {})).status).toBe(403);
    expect((await api.call("POST", "/v1/auth/google/start", undefined, undefined, { "sec-fetch-site": "cross-site" })).status).toBe(403);
  });
});

describe.skipIf(!hasDatabase)("a signed-in owner", () => {
  test("uses the merchant routes, only for their own account", async () => {
    const a = await signIn({ sub: "own-a" }, { business_name: "A" });
    const b = await signIn({ sub: "own-b" }, { business_name: "B" });
    expect((await as(a.cookie, "PUT", "/v1/account/payout_address", { address: ADDRESS })).status).toBe(200);
    const link = await as(a.cookie, "POST", "/v1/payment_links", { name: "Latte", amount: "4.50" });
    expect(link.status).toBe(201);
    expect((await as(a.cookie, "GET", `/v1/payment_links/${link.body.id}`)).status).toBe(200);
    expect((await as(b.cookie, "GET", `/v1/payment_links/${link.body.id}`)).status).toBe(404);
  });

  test("cannot be made to change anything by another site", async () => {
    const { cookie } = await signIn({ sub: "csrf" }, { business_name: "C" });
    for (const headers of [{}, { "sec-fetch-site": "cross-site" }]) {
      const res = await as(cookie, "POST", "/v1/stores", { name: "Centro" }, headers);
      expect([res.status, res.body.error.code]).toEqual([403, "cross_site_request"]);
    }
    expect((await as(cookie, "GET", "/v1/stores")).body.data).toHaveLength(1);
  });

  test("signs out: the cookie is removed and no longer works", async () => {
    const { cookie } = await signIn({ sub: "out" }, { business_name: "Out" });
    const res = await as(cookie, "POST", "/v1/auth/sign_out");
    expect(res.status).toBe(200);
    expect(cookieOf(res.headers, "capipay_session")).toContain("Max-Age=0");
    expect((await as(cookie, "GET", "/v1/auth/me")).status).toBe(401);
  });

  test("is signed out when the session expires", async () => {
    const { cookie, body } = await signIn({ sub: "old" }, { business_name: "Old" });
    await api.db.sql()`update member_sessions set expires_at = clock_timestamp() where member_id = ${body.member.id}`;
    expect((await as(cookie, "GET", "/v1/account")).status).toBe(401);
  });

  test("the database keeps no session that can be used", async () => {
    const { cookie } = await signIn({ sub: "hash" }, { business_name: "Hash" });
    const token = cookie.split("=")[1]!;
    const rows = await api.db.sql()`select token_hash from member_sessions`;
    expect(rows.some((r) => r.token_hash === token)).toBe(false);
  });

  test("an API key keeps working, and wins over a cookie", async () => {
    const { cookie } = await signIn({ sub: "both" }, { business_name: "Cookie" });
    const { api_key, account } = await api.newAccount("Key");
    expect((await api.call("GET", "/v1/account", api_key, undefined, { cookie })).body.id).toBe(account.id);
    expect((await api.call("GET", "/v1/account", "bad", undefined, { cookie })).status).toBe(401);
    expect((await api.call("GET", "/v1/auth/me", api_key)).status).toBe(401);
  });
});

describe.skipIf(!hasDatabase)("limits and configuration", () => {
  const limited = useApi({ googleKeys: async () => [google.publicKey], signIn: 2, member: 1 });
  const off = useApi({ googleClientId: null });
  const down = useApi({
    googleKeys: async () => {
      throw new Error("Google is down");
    },
  });

  test("sign-in is limited per IP, and so is a signed-in member before the database is read", async () => {
    const start = (ip: string) => limited.call("POST", "/v1/auth/google/start", undefined, undefined, { ...SAME, "cf-connecting-ip": ip });
    expect([(await start("1")).status, (await start("1")).status, (await start("1")).status, (await start("2")).status]).toEqual([
      200, 200, 429, 200,
    ]);
    const me = () => limited.call("GET", "/v1/auth/me", undefined, undefined, { cookie: `__Host-capipay_session=${"a".repeat(52)}` });
    expect([(await me()).status, (await me()).status]).toEqual([401, 429]);
  });

  test("without a Google client, only sign-in is off", async () => {
    const res = await off.call("POST", "/v1/auth/google/start", undefined, undefined, SAME);
    expect([res.status, res.body.error.code]).toEqual([503, "sign_in_unavailable"]);
    expect((await off.newAccount()).api_key).toStartWith("cpk_test_");
  });

  test("when Google cannot be reached it says so, and does not blame the person", async () => {
    const start = await down.call("POST", "/v1/auth/google/start", undefined, undefined, SAME);
    const credential = await google.credential({ nonce: start.body.nonce });
    const res = await down.call(
      "POST",
      "/v1/auth/google",
      undefined,
      { credential },
      { ...SAME, cookie: pair(cookieOf(start.headers, "capipay_nonce")) },
    );
    expect([res.status, res.body.error.code]).toEqual([503, "sign_in_unavailable"]);
  });
});
