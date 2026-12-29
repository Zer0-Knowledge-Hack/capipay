import { describe, expect, test } from "bun:test";
import { Keypair, Networks, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";
import { payWithExtension, type ExtensionWallet } from "../src/extension";
import { INSTRUCTIONS, NOW } from "./fixtures";

const buyer = Keypair.random();
const USDC = { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: INSTRUCTIONS.asset_issuer, balance: "4.5000000" };
const EXPIRES_AT = NOW + 600_000;

const read = (xdr: string) => TransactionBuilder.fromXDR(xdr, Networks.TESTNET) as Transaction;
const sign = (xdr: string) => {
  const tx = read(xdr);
  tx.sign(buyer);
  return tx.toXDR();
};

interface Setup {
  wallet?: Partial<ExtensionWallet>;
  balances?: unknown[];
  account?: () => Response | Promise<Response>;
  submit?: () => Response | Promise<Response>;
  instructions?: Partial<typeof INSTRUCTIONS>;
  expiresAt?: number;
}

/** Runs one payment against a fake wallet and a fake Horizon. Returns what the wallet was asked to sign and what was sent. */
async function pay({ wallet, balances = [USDC], account, submit, instructions, expiresAt = EXPIRES_AT }: Setup = {}) {
  const asked: string[] = [];
  const sent: string[] = [];
  const outcome = await payWithExtension(
    { instructions: { ...INSTRUCTIONS, ...instructions }, expiresAt },
    {
      now: () => NOW,
      wallet: {
        connect: async () => ({ ok: true, value: buyer.publicKey() }),
        networkPassphrase: async () => ({ ok: true, value: Networks.TESTNET }),
        ...wallet,
        sign: async (xdr, options) => {
          asked.push(xdr);
          return wallet?.sign ? wallet.sign(xdr, options) : { ok: true, value: sign(xdr) };
        },
      },
      fetch: async (url, init) => {
        if (init?.method === "POST") {
          sent.push(new URLSearchParams(String(init.body)).get("tx")!);
          return submit ? submit() : Response.json({ hash: "h" });
        }
        expect(url).toBe(`https://horizon-testnet.stellar.org/accounts/${buyer.publicKey()}`);
        return account ? account() : Response.json({ sequence: "41", balances });
      },
    },
  );
  return { outcome, asked, sent };
}

describe("payWithExtension", () => {
  test("asks to sign the payment of the session and sends it once", async () => {
    const { outcome, asked, sent } = await pay();
    expect(outcome).toBe("sent");
    expect(asked).toHaveLength(1);
    expect(sent).toHaveLength(1);

    const tx = read(sent[0]!);
    expect(tx.source).toBe(buyer.publicKey());
    expect(tx.sequence).toBe("42");
    expect(tx.memo.type).toBe("id");
    expect(String(tx.memo.value)).toBe(INSTRUCTIONS.memo);
    expect(tx.operations).toHaveLength(1);
    const [operation] = tx.operations;
    if (operation?.type !== "payment") throw new Error("expected a payment");
    expect(operation.destination).toBe(INSTRUCTIONS.destination);
    expect(operation.amount).toBe("4.5000000");
    expect(operation.asset.getCode()).toBe("USDC");
    expect(operation.asset.getIssuer()).toBe(INSTRUCTIONS.asset_issuer);
  });

  test("asks the wallet for the connected account on testnet", async () => {
    let options: unknown;
    await pay({ wallet: { sign: async (xdr, given) => ((options = given), { ok: true, value: sign(xdr) }) } });
    expect(options).toEqual({ address: buyer.publicKey(), networkPassphrase: Networks.TESTNET });
  });

  test("the network refuses the payment after three minutes, or when the session ends if that is sooner", async () => {
    const limit = async (expiresAt: number) => Number(read((await pay({ expiresAt })).asked[0]!).timeBounds!.maxTime);
    expect(await limit(EXPIRES_AT)).toBe(NOW / 1000 + 180);
    expect(await limit(NOW + 60_900)).toBe(NOW / 1000 + 60);
  });

  test("sends nothing when the buyer refuses to connect or to sign", async () => {
    const declined = async () => ({ ok: false, declined: true }) as const;
    const atConnect = await pay({ wallet: { connect: declined } });
    expect(atConnect).toEqual({ outcome: "declined", asked: [], sent: [] });
    const atSign = await pay({ wallet: { sign: declined } });
    expect(atSign.outcome).toBe("declined");
    expect(atSign.sent).toEqual([]);
  });

  test("asks to sign nothing on another network", async () => {
    const result = await pay({ wallet: { networkPassphrase: async () => ({ ok: true, value: Networks.PUBLIC }) } });
    expect(result).toEqual({ outcome: "wrong_network", asked: [], sent: [] });
    expect(await pay({ instructions: { network: "public" } })).toEqual({ outcome: "wrong_network", asked: [], sent: [] });
  });

  test("a wallet that cannot tell its network is asked to sign, and the network refuses what is not for it", async () => {
    const refused = (code: string) => () => Response.json({ extras: { result_codes: { transaction: code } } }, { status: 400 });
    const wallet = { networkPassphrase: undefined };
    expect((await pay({ wallet })).outcome).toBe("sent");
    expect((await pay({ wallet, submit: refused("tx_bad_auth") })).outcome).toBe("wrong_network");
    expect((await pay({ wallet, submit: refused("tx_bad_seq") })).outcome).toBe("failed");
    // This one said that it is on the right network, so the signature is wrong for another reason.
    expect((await pay({ submit: refused("tx_bad_auth") })).outcome).toBe("failed");
  });

  test("asks to sign nothing without enough of the right asset", async () => {
    const nothing: Awaited<ReturnType<typeof pay>> = { outcome: "no_funds", asked: [], sent: [] };
    expect(await pay({ balances: [{ ...USDC, balance: "4.4999999" }] })).toEqual(nothing);
    expect(await pay({ balances: [{ asset_type: "native", balance: "100.0000000" }] })).toEqual(nothing);
    expect(await pay({ balances: [{ ...USDC, asset_issuer: buyer.publicKey() }] })).toEqual(nothing);
    expect(await pay({ account: () => new Response(null, { status: 404 }) })).toEqual(nothing);
  });

  test("asks to sign nothing when the account cannot be read", async () => {
    const nothing: Awaited<ReturnType<typeof pay>> = { outcome: "failed", asked: [], sent: [] };
    expect(await pay({ account: () => new Response(null, { status: 500 }) })).toEqual(nothing);
    expect(await pay({ account: () => Promise.reject(new TypeError("offline")) })).toEqual(nothing);
    expect(await pay({ account: () => Response.json({}) })).toEqual(nothing);
  });

  test("never sends a transaction that is not the one it built", async () => {
    const other = async (xdr: string) => {
      const tx = TransactionBuilder.cloneFrom(read(xdr), { fee: "999", networkPassphrase: Networks.TESTNET }).build();
      tx.sign(buyer);
      return { ok: true, value: tx.toXDR() } as const;
    };
    for (const wallet of [{ sign: other }, { sign: async () => ({ ok: true, value: "junk" }) as const }]) {
      const { outcome, sent } = await pay({ wallet });
      expect(outcome).toBe("failed");
      expect(sent).toEqual([]);
    }
  });

  test("a refused transaction did not pay, but one without an answer may have", async () => {
    expect((await pay({ submit: () => new Response("{}", { status: 400 }) })).outcome).toBe("failed");
    expect((await pay({ submit: () => new Response(null, { status: 504 }) })).outcome).toBe("unconfirmed");
    expect((await pay({ submit: () => Promise.reject(new TypeError("offline")) })).outcome).toBe("unconfirmed");
  });

  test("a wallet that breaks sends nothing", async () => {
    const { outcome, sent } = await pay({ wallet: { sign: async () => ({ ok: false, declined: false }) } });
    expect(outcome).toBe("failed");
    expect(sent).toEqual([]);
    expect((await pay({ wallet: { connect: () => Promise.reject(new Error("boom")) } })).outcome).toBe("failed");
  });
});
