import { getNetwork, isConnected, requestAccess, signTransaction } from "@stellar/varial-sdk";
import type { ExtensionWallet, WalletAnswer } from "./extension";

/** A wallet extension that can pay on Stellar. */
export interface BrowserWallet {
  name: string;
  /** Whether this browser has it. Asks the buyer nothing. */
  installed(): Promise<boolean>;
  wallet: ExtensionWallet;
}

/** The SEP-43 code for a request that the buyer rejected. */
const DECLINED = -4;

const answer = (value: unknown, error?: unknown): WalletAnswer =>
  error || typeof value !== "string" || !value
    ? { ok: false, declined: (error as { code?: unknown } | undefined)?.code === DECLINED }
    : { ok: true, value };

/** Formerly Freighter. */
const varial: BrowserWallet = {
  name: "Varial",
  installed: async () => (await isConnected()).isConnected === true,
  wallet: {
    async connect() {
      const { address, error } = await requestAccess();
      return answer(address, error);
    },
    async networkPassphrase() {
      const { networkPassphrase, error } = await getNetwork();
      return answer(networkPassphrase, error);
    },
    async sign(xdr, options) {
      const { signedTxXdr, error } = await signTransaction(xdr, options);
      return answer(signedTxXdr, error);
    },
  },
};

type SignOptions = Parameters<ExtensionWallet["sign"]>[1];
type Ask = () => Promise<unknown>;

/** What the other extensions put in the page. Their calls follow the modules of Stellar Wallets Kit 2.8.0. */
interface Injected {
  hanaWallet?: {
    stellar?: { getPublicKey: Ask; signTransaction(request: { xdr: string; accountToSign: string; networkPassphrase: string }): Promise<unknown> };
  };
  rabet?: { connect: Ask; sign(xdr: string, network: "testnet"): Promise<unknown> };
  kleverWallet?: { stellar?: { getAddress: Ask; signTransaction(xdr: string, options: SignOptions): Promise<unknown> } };
  $onekey?: { stellar?: { getPublicKey: Ask; signTransaction(xdr: string, options: SignOptions): Promise<unknown> } };
  bitkeep?: { stellar?: { connect: Ask; signTransaction(xdr: string, options: SignOptions): Promise<unknown> } };
}

/** Some answer with the text itself and others with an object that has it under one of `keys`. */
async function ask(request: Ask, ...keys: string[]): Promise<WalletAnswer> {
  try {
    const given = await request();
    if (typeof given !== "object" || given === null) return answer(given);
    return answer(keys.map((key) => (given as Record<string, unknown>)[key]).find((value) => value));
  } catch (error) {
    return answer(null, error ?? true);
  }
}

function injected<T>(
  name: string,
  find: () => T | undefined,
  connect: (api: T) => Promise<unknown>,
  sign: (api: T, xdr: string, options: SignOptions) => Promise<unknown>,
): BrowserWallet {
  return {
    name,
    installed: async () => !!find(),
    wallet: {
      connect: () => ask(() => connect(find()!), "address", "publicKey"),
      sign: (xdr, options) => ask(() => sign(find()!, xdr, options), "signedTxXdr", "xdr"),
    },
  };
}

export const injectedWallets = (page: Injected): BrowserWallet[] => [
  injected(
    "Hana",
    () => page.hanaWallet?.stellar,
    (api) => api.getPublicKey(),
    (api, xdr, { address, networkPassphrase }) => api.signTransaction({ xdr, accountToSign: address, networkPassphrase }),
  ),
  // Payments are on testnet only (see NETWORKS in extension.ts).
  injected(
    "Rabet",
    () => page.rabet,
    (api) => api.connect(),
    (api, xdr) => api.sign(xdr, "testnet"),
  ),
  injected(
    "Klever",
    () => page.kleverWallet?.stellar,
    (api) => api.getAddress(),
    (api, xdr, options) => api.signTransaction(xdr, options),
  ),
  injected(
    "OneKey",
    () => page.$onekey?.stellar,
    (api) => api.getPublicKey(),
    (api, xdr, options) => api.signTransaction(xdr, options),
  ),
  injected(
    "Bitget Wallet",
    () => page.bitkeep?.stellar,
    (api) => api.connect(),
    (api, xdr, options) => api.signTransaction(xdr, options),
  ),
];

/**
 * Every wallet this page knows how to pay with. A wallet belongs here if it signs for Stellar on the network of the
 * session: MetaMask only does it on the main network, and Rainbow does not support Stellar.
 */
export const knownWallets = (): BrowserWallet[] => [varial, ...injectedWallets(globalThis as Injected)];

export async function findWallets(known: BrowserWallet[]): Promise<BrowserWallet[]> {
  const installed = await Promise.all(known.map((w) => w.installed().catch(() => false)));
  return known.filter((_, i) => installed[i]);
}
