import { describe, expect, test } from "bun:test";
import { sign } from "hono/jwt";
import { createGoogleIdentity, createGoogleKeys } from "../src/google";
import { CLIENT_ID, fakeGoogle } from "./google-keys";

const google = await fakeGoogle();
const verify = createGoogleIdentity(CLIENT_ID, async () => [google.publicKey]);

describe("a Google credential", () => {
  test("gives the person it belongs to", async () => {
    expect(await verify(await google.credential({ nonce: "n1" }), "n1")).toEqual({ sub: "1001", email: "ana@example.com", name: "Ana Lima" });
  });

  test("accepts both issuers that Google uses, and a verified email sent as text", async () => {
    expect(await verify(await google.credential({ nonce: "n1", iss: "accounts.google.com", email_verified: "true" }), "n1")).not.toBeNull();
  });

  test("uses the email when there is no name", async () => {
    expect((await verify(await google.credential({ nonce: "n1", name: undefined }), "n1"))?.name).toBe("ana@example.com");
  });

  test.each([
    ["another app", { aud: "other.apps.googleusercontent.com" }],
    ["another issuer", { iss: "https://accounts.example.com" }],
    ["another nonce", { nonce: "n2" }],
    ["no nonce", { nonce: undefined }],
    ["an email that is not verified", { email_verified: false }],
    ["an expired time", { exp: Math.floor(Date.now() / 1000) - 1 }],
    ["no expiry", { exp: undefined }],
    ["no person", { sub: undefined }],
  ])("is refused with %s", async (_, claims) => {
    expect(await verify(await google.credential({ nonce: "n1", ...claims }), "n1")).toBeNull();
  });

  test("is refused when somebody else signed it, or it is not a token", async () => {
    const impostor = await fakeGoogle();
    expect(await verify(await impostor.credential({ nonce: "n1" }), "n1")).toBeNull();
    expect(await verify(await sign({ sub: "1001", nonce: "n1" }, "secret", "HS256"), "n1")).toBeNull();
    for (const text of ["", "a.b.c", "not a token"]) expect(await verify(text, "n1")).toBeNull();
  });
});

describe("Google's keys", () => {
  const answer = (cacheControl: string) => Response.json({ keys: [google.publicKey] }, { headers: { "cache-control": cacheControl } });

  test("are kept for as long as Google says", async () => {
    let calls = 0;
    let now = 0;
    const keys = createGoogleKeys(
      async () => (calls++, answer("public, max-age=60, must-revalidate")),
      () => now,
    );
    await keys();
    now = 59_000;
    expect(await keys()).toHaveLength(1);
    expect(calls).toBe(1);
    now = 60_000;
    await keys();
    expect(calls).toBe(2);
  });

  test("are not kept without a time, and a failed read is an error", async () => {
    let calls = 0;
    const keys = createGoogleKeys(async () => (calls++, answer("no-store")));
    await keys();
    await keys();
    expect(calls).toBe(2);
    await expect(createGoogleKeys(async () => new Response("", { status: 500 }))()).rejects.toThrow(/500/);
  });
});
