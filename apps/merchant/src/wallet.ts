import { TESTNET_NETWORK_PASSPHRASE } from "@capipay/domain";

// Stellar testnet only. The secret key of a new wallet is shown once and never leaves the browser.
const HORIZON = "https://horizon-testnet.stellar.org";
const FRIENDBOT = "https://friendbot.stellar.org";
export const USDC = { code: "USDC", issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5" };

export type WalletState = "ready" | "not_found" | "no_usdc" | "unknown";
type Send = (url: string, init?: RequestInit) => Promise<Response>;
const send: Send = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });

/** Whether an address can receive the payouts. `unknown` when the network does not answer. */
export async function checkWallet(address: string, request: Send = send): Promise<WalletState> {
  try {
    const res = await request(`${HORIZON}/accounts/${encodeURIComponent(address)}`);
    if (res.status === 404) return "not_found";
    if (!res.ok) return "unknown";
    const { balances } = (await res.json()) as { balances: { asset_code?: string; asset_issuer?: string }[] };
    return balances.some((b) => b.asset_code === USDC.code && b.asset_issuer === USDC.issuer) ? "ready" : "no_usdc";
  } catch {
    return "unknown";
  }
}

/** A new testnet wallet, funded and ready to receive USDC. */
export async function createWallet(request: Send = send): Promise<{ address: string; secret: string }> {
  const { Account, Asset, BASE_FEE, Keypair, Operation, TransactionBuilder } = await import("@stellar/stellar-sdk");
  const pair = Keypair.random();
  const address = pair.publicKey();
  if (!(await request(`${FRIENDBOT}?addr=${address}`)).ok) throw new Error("Friendbot did not create the wallet");
  const res = await request(`${HORIZON}/accounts/${address}`);
  if (!res.ok) throw new Error(`Horizon answered ${res.status}`);
  const { sequence } = (await res.json()) as { sequence: string };
  const tx = new TransactionBuilder(new Account(address, sequence), {
    fee: String(Number(BASE_FEE) * 100),
    networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
  })
    .addOperation(Operation.changeTrust({ asset: new Asset(USDC.code, USDC.issuer) }))
    .setTimeout(60)
    .build();
  tx.sign(pair);
  const sent = await request(`${HORIZON}/transactions`, { method: "POST", body: new URLSearchParams({ tx: tx.toXDR() }) });
  if (!sent.ok) throw new Error(`Horizon refused the transaction: ${sent.status}`);
  return { address, secret: pair.secret() };
}
