import { describe, expect, test } from "bun:test";
import { useApi } from "./api";
import { browser } from "./browser";
import { hasDatabase } from "./db";
import { fakeGoogle } from "./google-keys";

const google = await fakeGoogle();
const api = useApi({ googleKeys: async () => [google.publicKey] });
const open = () => browser(api, google);
const PIN = "402918";

/** An owner, and a cashier who accepted the invitation on another device. */
async function team(sub: string, role = "cashier") {
  const owner = open();
  const { storeId, member } = await owner.owner(sub);
  const invited = await owner.call("POST", "/v1/members/invitations", { name: "Beto", role, store_ids: [storeId] });
  expect(invited.status).toBe(201);
  const counter = open();
  const accepted = await counter.call("POST", "/v1/auth/invitation/accept", { token: invited.body.token, pin: PIN });
  expect(accepted.status).toBe(201);
  return { owner, ownerId: member.id as string, counter, storeId, token: invited.body.token as string, beto: accepted.body.member };
}

const code = (res: { status: number; body: any }) => [res.status, res.body.error?.code];

describe.skipIf(!hasDatabase)("invitations", () => {
  test("show who invites, let the person in with a PIN, and work once", async () => {
    const owner = open();
    const { storeId } = await owner.owner("inv-1");
    const { body } = await owner.call("POST", "/v1/members/invitations", { name: "Beto", role: "cashier", store_ids: [storeId] });
    const counter = open();
    const seen = await counter.call("POST", "/v1/auth/invitation", { token: body.token });
    expect([seen.status, seen.body]).toEqual([200, { account: { name: "Cafe Lima" }, name: "Beto", role: "cashier" }]);

    const both = await Promise.all([open(), open()].map((b) => b.call("POST", "/v1/auth/invitation/accept", { token: body.token, pin: PIN })));
    expect(both.map((r) => r.status).sort()).toEqual([201, 404]);
    expect(both.find((r) => r.status === 201)!.body.member).toMatchObject({ name: "Beto", role: "cashier", email: null, store_ids: [storeId] });
    expect((await counter.call("POST", "/v1/auth/invitation", { token: body.token })).status).toBe(404);
  });

  test("stop working when they expire or are cancelled", async () => {
    const owner = open();
    const { storeId } = await owner.owner("inv-2");
    const invite = async () => (await owner.call("POST", "/v1/members/invitations", { name: "Beto", role: "cashier", store_ids: [storeId] })).body;
    const [a, b] = [await invite(), await invite()];
    await api.db.sql()`update member_invitations set expires_at = clock_timestamp() where id = ${a.invitation.id}`;
    expect((await owner.call("DELETE", `/v1/members/invitations/${b.invitation.id}`)).status).toBe(200);
    for (const { token } of [a, b]) expect((await open().call("POST", "/v1/auth/invitation/accept", { token, pin: PIN })).status).toBe(404);
    expect((await owner.call("GET", "/v1/members")).body.invitations).toEqual([]);
  });

  test("need a store of the same account, and never give the owner role", async () => {
    const owner = open();
    const { storeId } = await owner.owner("inv-3");
    const other = await open().owner("inv-4");
    const invite = (body: object) => owner.call("POST", "/v1/members/invitations", { name: "Beto", role: "cashier", store_ids: [storeId], ...body });
    expect(code(await invite({ store_ids: [other.storeId] }))).toEqual([422, "invalid_store"]);
    expect((await invite({ store_ids: [] })).status).toBe(400);
    expect((await invite({ role: "owner" })).status).toBe(400);
  });
});

describe.skipIf(!hasDatabase)("a PIN", () => {
  test("opens the next shift, only on a device where the person already entered", async () => {
    const { counter, beto } = await team("pin-1");
    await counter.call("POST", "/v1/auth/sign_out");
    expect((await counter.call("GET", "/v1/auth/me")).status).toBe(401);
    expect((await counter.call("GET", "/v1/auth/device")).body.members).toEqual([{ id: beto.id, name: "Beto", role: "cashier" }]);
    expect((await counter.call("POST", "/v1/auth/unlock", { member_id: beto.id, pin: PIN })).status).toBe(200);
    expect((await counter.call("GET", "/v1/auth/me")).body.member.id).toBe(beto.id);

    expect(code(await open().call("POST", "/v1/auth/unlock", { member_id: beto.id, pin: PIN }))).toEqual([401, "unauthorized"]);
  });

  test("is locked after five wrong tries, even if they arrive together", async () => {
    const { counter, beto } = await team("pin-2");
    const tries = await Promise.all(Array.from({ length: 8 }, () => counter.call("POST", "/v1/auth/unlock", { member_id: beto.id, pin: "111112" })));
    expect(tries.map((r) => r.status).sort()).toEqual([401, 401, 401, 401, 401, 429, 429, 429]);
    expect(code(await counter.call("POST", "/v1/auth/unlock", { member_id: beto.id, pin: PIN }))).toEqual([429, "pin_locked"]);
    await api.db.sql()`update members set pin_locked_until = clock_timestamp() where id = ${beto.id}`;
    expect((await counter.call("POST", "/v1/auth/unlock", { member_id: beto.id, pin: PIN })).status).toBe(200);
  });

  test("a right PIN clears the wrong tries before it", async () => {
    const { counter, beto } = await team("pin-3");
    const unlock = (pin: string) => counter.call("POST", "/v1/auth/unlock", { member_id: beto.id, pin });
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 4; i++) expect((await unlock("111112")).status).toBe(401);
      expect((await unlock(PIN)).status).toBe(200);
    }
  });

  test("has six digits that are not the easiest ones, and the database does not keep it", async () => {
    const { owner } = await team("pin-4");
    for (const pin of ["12345", "1234567", "abcdef", "000000", "123456", "654321"]) {
      expect((await owner.call("PUT", "/v1/auth/pin", { pin })).status).toBe(400);
    }
    expect((await owner.call("PUT", "/v1/auth/pin", { pin: PIN })).status).toBe(200);
    expect((await owner.call("GET", "/v1/auth/me")).body.member.has_pin).toBe(true);
    const rows = await api.db.sql()`select pin_hash from members where pin_hash is not null`;
    expect(rows.every((r) => /^[0-9a-f]{64}$/.test(r.pin_hash as string))).toBe(true);
    // The same PIN of two people is not recognizable.
    expect(new Set(rows.map((r) => r.pin_hash)).size).toBe(rows.length);
  });

  test("is changed with the current one, or after Google", async () => {
    const { counter, owner } = await team("pin-5");
    expect(code(await counter.call("PUT", "/v1/auth/pin", { pin: "508172" }))).toEqual([401, "wrong_pin"]);
    expect((await counter.call("PUT", "/v1/auth/pin", { pin: "508172", current_pin: "111112" })).status).toBe(401);
    expect((await counter.call("PUT", "/v1/auth/pin", { pin: "508172", current_pin: PIN })).status).toBe(200);
    for (const pin of ["508172", "508173"]) expect((await owner.call("PUT", "/v1/auth/pin", { pin })).status).toBe(200);
  });

  test("the owner can use one too, and a device can be forgotten", async () => {
    const { owner, ownerId } = await team("pin-6");
    await owner.call("PUT", "/v1/auth/pin", { pin: PIN });
    await owner.call("POST", "/v1/auth/sign_out");
    expect((await owner.call("POST", "/v1/auth/unlock", { member_id: ownerId, pin: PIN })).status).toBe(200);
    await owner.call("POST", "/v1/auth/device/forget");
    expect((await owner.call("GET", "/v1/auth/me")).status).toBe(401);
    expect((await owner.call("GET", "/v1/auth/device")).body.members).toEqual([]);
    expect((await owner.call("POST", "/v1/auth/unlock", { member_id: ownerId, pin: PIN })).status).toBe(401);
  });

  test("is off without its secret, and Google still works", async () => {
    const page = browser(noPin, google);
    await page.owner("off-1");
    expect(code(await page.call("PUT", "/v1/auth/pin", { pin: PIN }))).toEqual([503, "pin_unavailable"]);
  });
  const noPin = useApi({ googleKeys: async () => [google.publicKey], pinSecret: null });
});

describe.skipIf(!hasDatabase)("the people of an account", () => {
  test("only the owner manages them, and nobody else reaches the merchant routes yet", async () => {
    for (const role of ["cashier", "manager"]) {
      const { counter, storeId, ownerId } = await team(`role-${role}`, role);
      const refused = [
        await counter.call("GET", "/v1/members"),
        await counter.call("POST", "/v1/members/invitations", { name: "X", role: "cashier", store_ids: [storeId] }),
        await counter.call("POST", `/v1/members/${ownerId}/remove`),
        await counter.call("GET", "/v1/account"),
        await counter.call("PUT", "/v1/account/payout_address", { address: "G" }),
        await counter.call("GET", "/v1/payment_links"),
        await counter.call("GET", "/v1/webhook_endpoints"),
      ];
      expect(refused.map(code)).toEqual(refused.map(() => [403, "forbidden"]));
    }
  });

  test("a removed person is out at once, on every device", async () => {
    const { owner, counter, beto } = await team("rm-1");
    expect((await owner.call("GET", "/v1/members")).body.members.map((m: any) => m.name)).toEqual(["Ana Lima", "Beto"]);
    expect((await owner.call("POST", `/v1/members/${beto.id}/remove`)).status).toBe(200);
    expect((await counter.call("GET", "/v1/auth/me")).status).toBe(401);
    expect((await counter.call("POST", "/v1/auth/unlock", { member_id: beto.id, pin: PIN })).status).toBe(401);
    expect((await owner.call("GET", "/v1/members")).body.members).toHaveLength(1);
  });

  test("a lost PIN is replaced with a new invitation that ends the old sessions", async () => {
    const { owner, counter, beto } = await team("rst-1");
    const reset = await owner.call("POST", `/v1/members/${beto.id}/reset_access`);
    expect(reset.status).toBe(201);
    expect((await counter.call("GET", "/v1/auth/me")).status).toBe(401);
    expect((await counter.call("POST", "/v1/auth/unlock", { member_id: beto.id, pin: PIN })).status).toBe(401);
    const again = await open().call("POST", "/v1/auth/invitation/accept", { token: reset.body.token, pin: "508172" });
    expect([again.status, again.body.member.id]).toEqual([201, beto.id]);
  });

  test("removing a person also cancels the invitation to come back", async () => {
    const { owner, beto } = await team("rst-2");
    const reset = await owner.call("POST", `/v1/members/${beto.id}/reset_access`);
    await owner.call("POST", `/v1/members/${beto.id}/remove`);
    expect((await open().call("POST", "/v1/auth/invitation/accept", { token: reset.body.token, pin: "508172" })).status).toBe(404);
  });

  test("the owner cannot be removed, and another account is never reached", async () => {
    const a = await team("iso-1");
    const b = await team("iso-2");
    for (const path of ["remove", "reset_access"]) {
      expect((await a.owner.call("POST", `/v1/members/${a.ownerId}/${path}`)).status).toBe(404);
      expect((await a.owner.call("POST", `/v1/members/${b.beto.id}/${path}`)).status).toBe(404);
    }
    expect((await b.counter.call("GET", "/v1/auth/me")).status).toBe(200);
  });
});
