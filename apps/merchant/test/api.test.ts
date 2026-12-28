import { expect, test } from "bun:test";
import { createApi } from "../src/api";
import { checkWallet, USDC } from "../src/wallet";

const answering = (status: number, body: unknown) => async () => Response.json(body, { status });

test("a refusal carries the code of the API, and no answer is offline", async () => {
  const code = async (send: () => Promise<Response>) => createApi(send).me().then(() => null, (error) => error.code);
  expect(await code(answering(429, { error: { code: "pin_locked", message: "x" } }))).toBe("pin_locked");
  expect(await code(answering(500, null))).toBe("internal_error");
  expect(await code(async () => new Response("<html>"))).toBe("offline");
  expect(await code(async () => { throw new TypeError("network"); })).toBe("offline");
});

test("tells when the session is over, and a wrong PIN is not that", async () => {
  let ended = 0;
  for (const code of ["wrong_pin", "forbidden", "unauthorized"]) {
    await createApi(answering(401, { error: { code } }), () => void ended++).stores().catch(() => {});
    expect(ended).toBe(code === "unauthorized" ? 1 : 0);
  }
});

test("a memo of digits is sent as an ID and any other as text", async () => {
  const sent: any[] = [];
  const api = createApi(async (_, init) => (sent.push(JSON.parse(init.body as string)), Response.json({})));
  for (const memo of ["123", "ab1", null]) await api.setPayout("G", memo);
  expect(sent.map((b) => b.memo)).toEqual([{ type: "id", value: "123" }, { type: "text", value: "ab1" }, null]);
});

test("a wallet is ready only when it accepts the USDC of CapiPay", async () => {
  const usdc = { asset_code: USDC.code, asset_issuer: USDC.issuer };
  expect(await checkWallet("G", answering(200, { balances: [{}, usdc] }))).toBe("ready");
  expect(await checkWallet("G", answering(200, { balances: [{ ...usdc, asset_issuer: "GOTHER" }] }))).toBe("no_usdc");
  expect(await checkWallet("G", answering(404, {}))).toBe("not_found");
  expect(await checkWallet("G", answering(503, {}))).toBe("unknown");
  expect(await checkWallet("G", async () => { throw new Error("down"); })).toBe("unknown");
});
