import { formatUsdc, parseUsdc, TESTNET_NETWORK_PASSPHRASE, USDC_DECIMALS, type PayoutChannel, type PayoutMemo } from "@capipay/domain";
import { Account, Asset, Keypair, Memo, Operation, TransactionBuilder, xdr } from "@stellar/stellar-sdk/base";
import { z } from "zod";
import { createHorizonClient, HorizonError, latestLedger, type HorizonFetch } from "./horizon";

/** How long the network may accept a payout. Long enough for a busy network, short enough to retry soon. */
const VALID_SECONDS = 120;
/** The most a payout may cost, in stroops (0.001 XLM). The network charges less unless it is congested. */
const MAX_FEE_STROOPS = "10000";

/**
 * How long past its deadline a missing transaction is still not called expired, in ledger time. Horizon may be
 * several servers, and one that lags can miss a transaction that landed: paying again then would pay twice.
 */
const EXPIRY_MARGIN_MS = 10 * 60 * 1000;

const accountBody = z.object({
  sequence: z.string(),
  balances: z.array(z.object({ balance: z.string(), asset_code: z.string().optional(), asset_issuer: z.string().optional() })),
});
const transactionBody = z.object({ successful: z.boolean(), result_xdr: z.string() });

export interface StellarPayoutOptions {
  horizonUrl: string;
  /** CapiPay's receiving account: payouts leave from where payments arrive. */
  account: string;
  /** The secret seed of `account`. */
  secret: string;
  fetch?: HorizonFetch;
  now?: () => Date;
}

function keypairOf(secret: string, account: string): Keypair {
  let keypair: Keypair | null = null;
  try {
    keypair = Keypair.fromSecret(secret);
  } catch {
    // The SDK's error is dropped on purpose: it may quote the secret.
  }
  if (keypair?.publicKey() !== account) throw new Error("PAYOUT_SECRET must be the secret seed of RECEIVING_ACCOUNT");
  return keypair;
}

/** What an account holds of an asset. Null without a trustline. */
function balanceOf(account: z.infer<typeof accountBody>, asset: Asset): bigint | null {
  const line = account.balances.find((b) => b.asset_code === asset.getCode() && b.asset_issuer === asset.getIssuer());
  return line ? parseUsdc(line.balance) : null;
}

function assetOf(id: string): Asset {
  const [code, issuer] = id.split(":");
  if (!code || !issuer) throw new Error(`Payouts in the asset "${id}" are not supported on Stellar`);
  return new Asset(code, issuer);
}

/** Stellar takes amounts as decimal strings with up to 7 decimals, which is the internal unit. */
function amountOf(amount: bigint): string {
  const [whole, fraction = ""] = formatUsdc(amount).split(".");
  return `${whole}.${fraction.padEnd(USDC_DECIMALS, "0")}`;
}

function memoOf(memo: PayoutMemo | null): Memo {
  if (memo === null) return Memo.none();
  return memo.type === "id" ? Memo.id(memo.value) : Memo.text(memo.value);
}

function failureOf(resultXdr: string): string {
  try {
    return JSON.stringify((xdr.TransactionResult.fromXDR(resultXdr, "base64").toJSON() as { result: unknown }).result);
  } catch {
    return `failed on the network: ${resultXdr}`;
  }
}

/** Sends payouts on Stellar testnet. */
export function createStellarPayouts(options: StellarPayoutOptions): PayoutChannel {
  const { account } = options;
  const keypair = keypairOf(options.secret, account);
  const horizon = createHorizonClient(options.horizonUrl, options.fetch);
  const now = options.now ?? (() => new Date());

  return {
    async prepare({ asset: assetId, amount, destination }) {
      if (destination.address === account) throw new Error("The payout destination is CapiPay's own account");
      const asset = assetOf(assetId);
      // Known failures are found here: a transaction that fails on the network still costs its fee.
      const receiver = await horizon.get(`/accounts/${destination.address}`, accountBody).catch((error: unknown) => {
        // A 400 means Horizon rejects this address. Either way only this payout is affected, not the queue.
        const isAboutAddress = error instanceof HorizonError && (error.status === 404 || error.status === 400);
        if (isAboutAddress) throw new Error("The payout destination does not exist on the network");
        throw error;
      });
      if (balanceOf(receiver, asset) === null) throw new Error(`The payout destination has no trustline to ${asset.getCode()}`);
      const own = await horizon.get(`/accounts/${account}`, accountBody);
      if ((balanceOf(own, asset) ?? 0n) < amount) throw new Error(`CapiPay does not hold enough ${asset.getCode()} to send this payout`);
      const maxTime = Math.floor(now().getTime() / 1000) + VALID_SECONDS;
      const tx = new TransactionBuilder(new Account(account, own.sequence), {
        fee: MAX_FEE_STROOPS,
        networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
        timebounds: { minTime: 0, maxTime },
      })
        .addOperation(Operation.payment({ destination: destination.address, asset, amount: amountOf(amount) }))
        .addMemo(memoOf(destination.memo))
        .build();
      tx.sign(keypair);
      const transactionHash = Array.from(tx.hash(), (byte) => byte.toString(16).padStart(2, "0")).join("");
      return { transactionHash, envelope: tx.toXDR(), validUntil: new Date(maxTime * 1000) };
    },

    async submit(envelope) {
      const res = await horizon.post("/transactions", new URLSearchParams({ tx: envelope }));
      // Horizon's answer is only a hint (it can time out on a transaction that lands): `outcome` decides.
      if (!res.ok) console.error(`Horizon answered ${res.status} to a payout`, (await res.text()).slice(0, 1000));
    },

    async outcome({ transactionHash, validUntil }) {
      // The ledger goes first: a transaction missing after it was read cannot be in it or in an earlier one.
      const ledger = await latestLedger(horizon);
      try {
        const tx = await horizon.get(`/transactions/${transactionHash}`, transactionBody);
        return tx.successful ? { kind: "confirmed" } : { kind: "failed", error: failureOf(tx.result_xdr) };
      } catch (error) {
        if (!(error instanceof HorizonError && error.status === 404)) throw error;
      }
      return new Date(ledger.closed_at).getTime() > validUntil.getTime() + EXPIRY_MARGIN_MS ? { kind: "expired" } : { kind: "unknown" };
    },
  };
}
