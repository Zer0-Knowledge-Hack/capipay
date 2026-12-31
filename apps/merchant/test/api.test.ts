import { expect, test } from "bun:test";
import { createApi } from "../src/api";
import { Keypair, Networks, TransactionBuilder } from "@stellar/stellar-sdk";
import { checkWallet, createWallet, USDC } from "../src/wallet";

const answering = (status: number, body: unknown) => async () => Response.json(body, { status });

test("a refusal carries the code of the API, and no answer is offline", async () => {
  const code = async (send: () => Promise<Response>) =>
    createApi(send)
      .me()
      .then(
        () => null,
        (error) => error.code,
      );
  expect(await code(answering(429, { error: { code: "pin_locked", message: "x" } }))).toBe("pin_locked");
  expect(await code(answering(500, null))).toBe("internal_error");
  expect(await code(async () => new Response("<html>"))).toBe("offline");
  expect(
    await code(async () => {
      throw new TypeError("network");
    }),
  ).toBe("offline");
});

test("tells when the session is over, and a wrong PIN is not that", async () => {
  let ended = 0;
  for (const code of ["wrong_pin", "forbidden", "unauthorized"]) {
    await createApi(answering(401, { error: { code } }), () => void ended++)
      .stores()
      .catch(() => {});
    expect(ended).toBe(code === "unauthorized" ? 1 : 0);
  }
});

test("a charge sends its key, and a photo goes as it is", async () => {
  const sent: RequestInit[] = [];
  const api = createApi(async (_, init) => (sent.push(init), Response.json({})));
  await api.charge({ amount: "1.00" }, "store_1", "key-1");
  expect(sent[0]!.headers).toEqual({ "idempotency-key": "key-1", "content-type": "application/json" });
  const photo = new Blob(["x"], { type: "image/jpeg" });
  await api.setPhoto("prod_1", photo);
  expect(sent[1]!.body).toBe(photo);
});

test("a wallet is ready only when it accepts the USDC of CapiPay", async () => {
  const usdc = { asset_code: USDC.code, asset_issuer: USDC.issuer };
  expect(await checkWallet("G", answering(200, { balances: [{}, usdc] }))).toBe("ready");
  expect(await checkWallet("G", answering(200, { balances: [{ ...usdc, asset_issuer: "GOTHER" }] }))).toBe("no_usdc");
  expect(await checkWallet("G", answering(404, {}))).toBe("not_found");
  expect(await checkWallet("G", answering(503, {}))).toBe("unknown");
  expect(
    await checkWallet("G", async () => {
      throw new Error("down");
    }),
  ).toBe("unknown");
});

test("a new wallet is funded and accepts the USDC of CapiPay before it is used", async () => {
  const calls: string[] = [];
  let xdr = "";
  const network = (refuse?: string) => async (url: string, init?: RequestInit) => {
    calls.push(new URL(url).host + new URL(url).pathname.replace(/G[A-Z2-7]{55}/, "G"));
    if (init?.body) xdr = (init.body as URLSearchParams).get("tx")!;
    return Response.json({ sequence: "7" }, { status: refuse && url.includes(refuse) ? 400 : 200 });
  };
  const { address, secret } = await createWallet(network());
  expect(Keypair.fromSecret(secret).publicKey()).toBe(address);
  expect(calls).toEqual(["friendbot.stellar.org/", "horizon-testnet.stellar.org/accounts/G", "horizon-testnet.stellar.org/transactions"]);
  const tx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET) as any;
  expect([tx.source, tx.operations[0].type, tx.operations[0].line.code, tx.operations[0].line.issuer]).toEqual([
    address,
    "changeTrust",
    USDC.code,
    USDC.issuer,
  ]);
  for (const step of ["friendbot", "/accounts/", "/transactions"]) await expect(createWallet(network(step))).rejects.toThrow();
});

test("a file of sales arrives as it is, and its failure has a reason", async () => {
  const file = createApi(async () => new Response("id\r\n", { headers: { "content-type": "text/csv; charset=utf-8" } }));
  expect(await (await file.exportSales("from=x")).text()).toBe("id\r\n");
  const large = createApi(async () => Response.json({ error: { code: "export_too_large" } }, { status: 422 }));
  await expect(large.exportSales("from=x")).rejects.toMatchObject({ code: "export_too_large" });
});
