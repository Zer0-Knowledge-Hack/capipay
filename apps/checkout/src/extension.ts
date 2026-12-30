import { parseUsdc, TESTNET_NETWORK_PASSPHRASE } from "@capipay/domain";
import { Asset, Memo, Operation, TransactionBuilder, Account, type Transaction } from "@stellar/stellar-sdk/base";
import type { Instructions } from "./session";

/** What a wallet extension answers. `declined`: the buyer said no, which is not an error. */
export type WalletAnswer = { ok: true; value: string } | { ok: false; declined: boolean };

export interface ExtensionWallet {
  /** Asks the buyer to share their address with this page. */
  connect(): Promise<WalletAnswer>;
  /** Only for wallets that can tell which network they are on. */
  networkPassphrase?: (() => Promise<WalletAnswer>) | undefined;
  sign(xdr: string, options: { address: string; networkPassphrase: string }): Promise<WalletAnswer>;
}

/**
 * How the attempt ended. Only `sent` and `unconfirmed` may have moved money: `unconfirmed` means that the
 * transaction was sent and its answer never came, so the buyer must not pay again before it runs out of time.
 */
export type PayOutcome = "sent" | "unconfirmed" | "declined" | "wrong_network" | "no_funds" | "failed";

export interface PayDeps {
  wallet: ExtensionWallet;
  /** The server's time. */
  now(): number;
  fetch(url: string, init?: RequestInit): Promise<Response>;
}

/** Test networks only until mainnet is approved. The page's Content-Security-Policy allows this Horizon and no other. */
const NETWORKS: Record<string, { passphrase: string; horizon: string } | undefined> = {
  testnet: { passphrase: TESTNET_NETWORK_PASSPHRASE, horizon: "https://horizon-testnet.stellar.org" },
};
/** The most the buyer may pay for the transaction, 0.001 XLM. The network charges less unless it is busy. */
const MAX_FEE_STROOPS = "10000";
/** The network refuses the transaction after this, so an attempt without an answer ends by itself. */
const MAX_AGE_SECONDS = 180;
const READ_TIMEOUT_MS = 10_000;
/** Horizon answers when the transaction is in a ledger, or with a 504 after about a minute. */
const SUBMIT_TIMEOUT_MS = 65_000;

interface HorizonAccount {
  sequence: string;
  balances: { asset_code?: string; asset_issuer?: string; balance: string }[];
}

const refusal = (answer: { declined: boolean }): PayOutcome => (answer.declined ? "declined" : "failed");

/** The hash of a signed transaction, or null if it is not one. */
function hashOf(xdr: string, passphrase: string): string | null {
  try {
    return TransactionBuilder.fromXDR(xdr, passphrase).hash().toString();
  } catch {
    return null;
  }
}

/** Whether Horizon refused the transaction for its signature, as it does with one made for another network. */
const isBadSignature = (refused: Response): Promise<boolean> =>
  refused.json().then(
    (body) => body?.extras?.result_codes?.transaction === "tx_bad_auth",
    () => false,
  );

function buildPayment(source: string, sequence: string, passphrase: string, pay: Instructions, maxTime: number): Transaction {
  return new TransactionBuilder(new Account(source, sequence), {
    fee: MAX_FEE_STROOPS,
    networkPassphrase: passphrase,
    timebounds: { minTime: 0, maxTime },
  })
    .addOperation(Operation.payment({ destination: pay.destination, asset: new Asset(pay.asset_code, pay.asset_issuer), amount: pay.amount }))
    .addMemo(Memo.id(pay.memo))
    .build();
}

/**
 * Pays what is due on a session from a wallet extension. The payment is recorded like any other: when the watcher
 * sees it on the network. Nothing here marks a session as paid.
 */
export async function payWithExtension(
  { instructions, expiresAt }: { instructions: Instructions; expiresAt: number },
  { wallet, now, fetch }: PayDeps,
): Promise<PayOutcome> {
  const network = NETWORKS[instructions.network];
  if (!network) return "wrong_network";
  let signed: string;
  try {
    const address = await wallet.connect();
    if (!address.ok) return refusal(address);
    if (wallet.networkPassphrase) {
      const passphrase = await wallet.networkPassphrase();
      if (!passphrase.ok) return refusal(passphrase);
      if (passphrase.value !== network.passphrase) return "wrong_network";
    }

    const res = await fetch(`${network.horizon}/accounts/${address.value}`, { signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
    if (res.status === 404) return "no_funds";
    if (!res.ok) return "failed";
    const account = (await res.json()) as HorizonAccount;
    const held = account.balances.find((b) => b.asset_code === instructions.asset_code && b.asset_issuer === instructions.asset_issuer);
    if (!held || parseUsdc(held.balance) < parseUsdc(instructions.amount)) return "no_funds";

    const maxTime = Math.floor(Math.min(now() + MAX_AGE_SECONDS * 1000, expiresAt) / 1000);
    const tx = buildPayment(address.value, account.sequence, network.passphrase, instructions, maxTime);
    const answer = await wallet.sign(tx.toXDR(), { address: address.value, networkPassphrase: network.passphrase });
    if (!answer.ok) return refusal(answer);
    // The wallet hands back a transaction: send it only if it is the payment that was asked for.
    if (hashOf(answer.value, network.passphrase) !== tx.hash().toString()) return "failed";
    signed = answer.value;
  } catch (error) {
    console.error("the payment from the extension was not sent", error);
    return "failed";
  }

  try {
    const res = await fetch(`${network.horizon}/transactions`, {
      method: "POST",
      body: new URLSearchParams({ tx: signed }),
      signal: AbortSignal.timeout(SUBMIT_TIMEOUT_MS),
    });
    if (res.ok) return "sent";
    if (res.status !== 400) return "unconfirmed";
    return !wallet.networkPassphrase && (await isBadSignature(res)) ? "wrong_network" : "failed";
  } catch {
    return "unconfirmed";
  }
}
