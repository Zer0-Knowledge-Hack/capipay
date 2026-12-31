import { describe, expect, test } from "bun:test";
import { Account, Keypair, Networks } from "@stellar/stellar-sdk";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll } from "bun:test";
import { assertOutsideRepo, buildPaymentTx, buildTrustlineTx, createTestnetAccount } from "../scripts/testnet-tools";
import { TESTNET_USDC } from "../src/networks";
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

  test("can pay without a memo, to test unknown_reference", () => {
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

describe("assertOutsideRepo with real paths", () => {
  let dir: string;
  let repo: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "capipay-outside-"));
    repo = join(dir, "repo");
    await mkdir(join(repo, "sub"), { recursive: true });
    await mkdir(join(dir, "elsewhere"));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  test("a folder whose name starts with two dots is inside the repository", () => {
    expect(() => assertOutsideRepo(join(repo, "..x", "a.secret"), repo)).toThrow(/outside/);
    expect(() => assertOutsideRepo(join(repo, "..", "elsewhere", "a.secret"), repo)).not.toThrow();
  });

  test("the repository root itself and a path that climbs back into it are refused", () => {
    expect(() => assertOutsideRepo(repo, repo)).toThrow(/outside/);
    expect(() => assertOutsideRepo(join(dir, "elsewhere", "..", "repo", "sub", "a.secret"), repo)).toThrow(/outside/);
  });

  test("a symlink that points into the repository is refused", async () => {
    const link = join(dir, "elsewhere", "link");
    try {
      await symlink(join(repo, "sub"), link, "junction");
    } catch {
      return; // no permission to create links here
    }
    expect(() => assertOutsideRepo(join(link, "a.secret"), repo)).toThrow(/outside/);
  });
});

describe("createTestnetAccount", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "capipay-account-"));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  const repo = () => join(dir, "no-such-repo");

  test("writes nothing when Friendbot refuses to fund the account", async () => {
    const file = join(dir, "refused.secret");
    const fetcher = async () => new Response("nope", { status: 503 });
    await expect(createTestnetAccount(file, repo(), TESTNET_USDC, { fetch: fetcher, trust: async () => {} })).rejects.toThrow(
      /Friendbot answered 503/,
    );
    expect(existsSync(file)).toBe(false);
  });

  test("writes the secret (0600) after funding, before the trustline, and returns the public key", async () => {
    const file = join(dir, "funded.secret");
    const funded: string[] = [];
    const fetcher = async (url: string | URL | Request) => (funded.push(String(url)), new Response("{}", { status: 200 }));
    let fileExistedAtTrust = false;
    const key = await createTestnetAccount(file, repo(), TESTNET_USDC, {
      fetch: fetcher,
      trust: async () => void (fileExistedAtTrust = existsSync(file)),
    });
    expect(funded).toEqual([`https://friendbot.stellar.org?addr=${key}`]);
    expect(fileExistedAtTrust).toBe(true);
    expect(Keypair.fromSecret((await readFile(file, "utf8")).trim()).publicKey()).toBe(key);
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  test("refuses to overwrite an existing secret without calling Friendbot", async () => {
    const file = join(dir, "funded.secret");
    let called = false;
    const fetcher = async () => ((called = true), new Response("{}"));
    await expect(createTestnetAccount(file, repo(), TESTNET_USDC, { fetch: fetcher, trust: async () => {} })).rejects.toThrow(/already exists/);
    expect(called).toBe(false);
  });
});
