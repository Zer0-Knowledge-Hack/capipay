import { Asset, Horizon, Keypair, Memo, Networks, Operation, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";
import { formatUsdc, parseUsdc, type UsdcAsset } from "@capipay/domain";
import { existsSync } from "node:fs";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { relative, resolve } from "node:path";

/** Maintainer tooling for testnet only. Never imported by the Worker. */
export const HORIZON_TESTNET = "https://horizon-testnet.stellar.org";
const FRIENDBOT = "https://friendbot.stellar.org";
const TIMEOUT_SECONDS = 120;

/** An account to build from: a loaded Horizon account or a plain Account. */
type Source = ConstructorParameters<typeof TransactionBuilder>[0];

const sevenDecimals = (amount: bigint) => {
  const [whole, frac = ""] = formatUsdc(amount).split(".");
  return `${whole}.${frac.padEnd(7, "0")}`;
};

export function buildTrustlineTx(source: Source, usdc: UsdcAsset, fee: string): Transaction {
  return new TransactionBuilder(source, { fee, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.changeTrust({ asset: new Asset(usdc.code, usdc.issuer) }))
    .setTimeout(TIMEOUT_SECONDS)
    .build();
}

export function buildPaymentTx(
  source: Source,
  p: { to: string; amount: bigint; memo: bigint | null; usdc: UsdcAsset; fee: string; native?: boolean },
): Transaction {
  const asset = p.native ? Asset.native() : new Asset(p.usdc.code, p.usdc.issuer);
  return new TransactionBuilder(source, { fee: p.fee, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: p.to, asset, amount: sevenDecimals(p.amount) }))
    .addMemo(p.memo === null ? Memo.none() : Memo.id(p.memo.toString()))
    .setTimeout(TIMEOUT_SECONDS)
    .build();
}

/** Secrets never live in the repository: refuse any path inside it. */
export function assertOutsideRepo(path: string, repoRoot: string): void {
  const rel = relative(resolve(repoRoot), resolve(path));
  if (!rel.startsWith("..") && !rel.startsWith("/")) {
    throw new Error(`Secret files must be outside the repository (${repoRoot})`);
  }
}

/** Creates a funded testnet account with a USDC trustline. The secret goes only to `secretFile` (0600). */
export async function createTestnetAccount(secretFile: string, repoRoot: string, usdc: UsdcAsset): Promise<string> {
  assertOutsideRepo(secretFile, repoRoot);
  if (existsSync(secretFile)) throw new Error(`${secretFile} already exists; refusing to overwrite a secret`);
  const keypair = Keypair.random();
  await writeFile(secretFile, `${keypair.secret()}\n`, { mode: 0o600, flag: "wx" });
  await chmod(secretFile, 0o600);

  const funded = await fetch(`${FRIENDBOT}?addr=${keypair.publicKey()}`);
  if (!funded.ok) throw new Error(`Friendbot answered ${funded.status}`);

  const server = new Horizon.Server(HORIZON_TESTNET);
  const tx = buildTrustlineTx(await server.loadAccount(keypair.publicKey()), usdc, String(await server.fetchBaseFee()));
  tx.sign(keypair);
  await server.submitTransaction(tx);
  return keypair.publicKey();
}

/** Sends a USDC payment (or XLM with `native`, to test wrong_asset) from the account whose secret is in `secretFile`. Returns the transaction hash. */
export async function payUsdc(
  secretFile: string,
  p: { to: string; amount: string; memo: bigint | null; usdc: UsdcAsset; native?: boolean },
): Promise<string> {
  const keypair = Keypair.fromSecret((await readFile(secretFile, "utf8")).trim());
  const server = new Horizon.Server(HORIZON_TESTNET);
  const tx = buildPaymentTx(await server.loadAccount(keypair.publicKey()), {
    to: p.to,
    amount: parseUsdc(p.amount),
    memo: p.memo,
    usdc: p.usdc,
    fee: String(await server.fetchBaseFee()),
    native: p.native ?? false,
  });
  tx.sign(keypair);
  return (await server.submitTransaction(tx)).hash;
}
