import { describe, expect, test } from "bun:test";
import { findWallets, injectedWallets } from "../src/wallets";

const OPTIONS = { address: "GBUYER", networkPassphrase: "Test SDF Network ; September 2015" };

/** What each extension puts in the page, answering in its own way. `asked` records what it was given. */
function page(asked: unknown[] = []) {
  const record =
    <T>(value: T) =>
    async (...args: unknown[]) => (asked.push(...args), value);
  return {
    hanaWallet: { stellar: { getPublicKey: record("GHANA"), signTransaction: record("SIGNED") } },
    rabet: { connect: record({ publicKey: "GRABET" }), sign: record({ xdr: "SIGNED" }) },
    kleverWallet: { stellar: { getAddress: record({ address: "GKLEVER" }), signTransaction: record({ signedTxXdr: "SIGNED" }) } },
    $onekey: { stellar: { getPublicKey: record("GONEKEY"), signTransaction: record({ signedTxXdr: "SIGNED" }) } },
    bitkeep: { stellar: { connect: record("GBITGET"), signTransaction: record("SIGNED") } },
  };
}

describe("the wallets of this browser", () => {
  test("only the installed ones are found, and an Ethereum wallet is not one of them", async () => {
    const names = async (window: object) => (await findWallets(injectedWallets(window))).map((w) => w.name);
    expect(await names({})).toEqual([]);
    expect(await names({ ethereum: { isMetaMask: true, isRainbow: true } })).toEqual([]);
    expect(await names({ rabet: page().rabet })).toEqual(["Rabet"]);
    // OneKey and Bitget also work on other networks: without Stellar they cannot pay.
    expect(await names({ $onekey: { ethereum: {} }, bitkeep: { ethereum: {} } })).toEqual([]);
    expect(await names(page())).toEqual(["Hana", "Rabet", "Klever", "OneKey", "Bitget Wallet"]);
  });

  test("one that breaks while it is looked for does not hide the others", async () => {
    const [rabet] = injectedWallets({ rabet: page().rabet }).filter((w) => w.name === "Rabet");
    const broken = { ...rabet!, name: "Broken", installed: () => Promise.reject(new Error("boom")) };
    expect((await findWallets([broken, rabet!])).map((w) => w.name)).toEqual(["Rabet"]);
  });

  test("each one gives the address and the signed transaction", async () => {
    const found = await findWallets(injectedWallets(page()));
    const addresses = await Promise.all(found.map((w) => w.wallet.connect()));
    expect(addresses.map((a) => a.ok && a.value)).toEqual(["GHANA", "GRABET", "GKLEVER", "GONEKEY", "GBITGET"]);
    for (const { wallet } of found) expect(await wallet.sign("XDR", OPTIONS)).toEqual({ ok: true, value: "SIGNED" });
  });

  test("each one is told to sign for the network of the session", async () => {
    for (const { name, wallet } of injectedWallets(page())) {
      const asked: unknown[] = [];
      const same = injectedWallets(page(asked)).find((w) => w.name === name)!;
      await same.wallet.sign("XDR", OPTIONS);
      expect(JSON.stringify(asked)).toContain(name === "Rabet" ? '"testnet"' : OPTIONS.networkPassphrase);
      expect(wallet.networkPassphrase).toBeUndefined();
    }
  });

  test("a refusal is told apart from an error, and an empty answer is not a signature", async () => {
    const rabet = (sign: () => Promise<unknown>) => injectedWallets({ rabet: { connect: sign, sign } }).find((w) => w.name === "Rabet")!.wallet;
    expect(await rabet(() => Promise.reject({ code: -4 })).sign("XDR", OPTIONS)).toEqual({ ok: false, declined: true });
    expect(await rabet(() => Promise.reject(new Error("boom"))).connect()).toEqual({ ok: false, declined: false });
    expect(await rabet(async () => ({})).sign("XDR", OPTIONS)).toEqual({ ok: false, declined: false });
    expect(await rabet(async () => undefined).connect()).toEqual({ ok: false, declined: false });
  });
});
