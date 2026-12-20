import { describe, expect, test } from "bun:test";
import { Account, Keypair, Networks } from "@stellar/stellar-sdk";
import { assertOutsideRepo, buildPaymentTx, buildTrustlineTx } from "../scripts/testnet-tools";
import { TESTNET_USDC } from "../src/public-routes";
import { RECEIVING } from "./fakes";

const source = Keypair.random();
const account = () => new Account(source.publicKey(), "100");

describe("buildTrustlineTx", () => {
  test("adds a trustline to Circle's testnet USDC, on testnet", () => {
    const tx = buildTrustlineTx(account(), TESTNET_USDC, "100");
    expect(tx.networkPassphrase).toBe(Networks.TESTNET);
    expect(tx.operations).toHaveLength(1);
    const op = tx.operations[0]!;
    expect(op.type).toBe("changeTrust");
    if (op.type !== "changeTrust") throw new Error("unreachable");
    expect(op.line).toMatchObject({ code: "USDC", issuer: TESTNET_USDC.issuer });
  });
});

describe("buildPaymentTx", () => {
  test("pays USDC with the session's MEMO_ID", () => {
    const tx = buildPaymentTx(account(), { to: RECEIVING, amount: 45_000_000n, memo: 85200262852453287n, usdc: TESTNET_USDC, fee: "100" });
    expect(tx.memo.type).toBe("id");
    expect(tx.memo.value).toBe("85200262852453287");
    const op = tx.operations[0]!;
    if (op.type !== "payment") throw new Error(`expected a payment, got ${op.type}`);
    expect(op.destination).toBe(RECEIVING);
    expect(op.amount).toBe("4.5000000");
    expect(op.asset.getCode()).toBe("USDC");
    expect(op.asset.getIssuer()).toBe(TESTNET_USDC.issuer);
  });

  test("can pay without a memo, to test unknown_memo", () => {
    const tx = buildPaymentTx(account(), { to: RECEIVING, amount: 1n, memo: null, usdc: TESTNET_USDC, fee: "100" });
    expect(tx.memo.type).toBe("none");
    const op = tx.operations[0]!;
    if (op.type !== "payment") throw new Error("unreachable");
    expect(op.amount).toBe("0.0000001");
  });
});

test("pays native XLM when asked, to test wrong_asset", () => {
  const tx = buildPaymentTx(account(), { to: RECEIVING, amount: 10_000_000n, memo: 5n, usdc: TESTNET_USDC, fee: "100", native: true });
  const op = tx.operations[0]!;
  if (op.type !== "payment") throw new Error("unreachable");
  expect(op.asset.isNative()).toBe(true);
});

describe("assertOutsideRepo", () => {
  test("refuses a secret file inside the repository", () => {
    expect(() => assertOutsideRepo("/mnt/c/Capipay/apps/api/receiving.secret", "/mnt/c/Capipay")).toThrow(/outside/);
    expect(() => assertOutsideRepo("/mnt/c/Capipay/x.secret", "/mnt/c/Capipay")).toThrow(/outside/);
  });

  test("accepts a path outside it, including a sibling with the same prefix", () => {
    expect(() => assertOutsideRepo("/home/me/.capipay/receiving.secret", "/mnt/c/Capipay")).not.toThrow();
    expect(() => assertOutsideRepo("/mnt/c/Capipay-secrets/receiving.secret", "/mnt/c/Capipay")).not.toThrow();
  });
});
