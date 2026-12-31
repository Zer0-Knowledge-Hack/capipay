import {
  formatUsdc,
  parseUsdc,
  PaymentSourceError,
  TESTNET_NETWORK_PASSPHRASE,
  USDC_DECIMALS,
  type PayoutChannel,
  type PayoutMemo,
} from "@capipay/domain";
import { Account, Asset, Keypair, Memo, Operation, Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk/base";
import { z } from "zod";
import { createHorizonClient, HorizonError, horizonError, latestLedger, type HorizonFetch } from "./horizon";

/** How long the network may accept a payout. Long enough for a busy network, short enough to retry soon. */
const VALID_SECONDS = 120;
/** The most a payout may cost, in stroops (0.001 XLM). The network charges less unless it is congested. */
const MAX_FEE_STROOPS = "10000";
/** The XLM an account must keep for each of its entries, in stroops (0.5 XLM). */
const BASE_RESERVE_STROOPS = 5_000_000n;

/**
 * How long past its deadline a missing transaction is still not called expired, in ledger time. Horizon may be
 * several servers, and one that lags can miss a transaction that landed: paying again then would pay twice.
 */
const EXPIRY_MARGIN_MS = 10 * 60 * 1000;

const accountBody = z.object({
  sequence: z.string(),
  balances: z.array(
    z.object({
      balance: z.string(),
      asset_code: z.string().optional(),
      asset_issuer: z.string().optional(),
      // Only trustlines carry these.
      limit: z.string().optional(),
      buying_liabilities: z.string().optional(),
      is_authorized: z.boolean().optional(),
    }),
  ),
});
/** CapiPay's own account, with what its spendable XLM depends on. */
const ownAccountBody = accountBody.extend({
  subentry_count: z.number().int(),
  num_sponsoring: z.number().int(),
  num_sponsored: z.number().int(),
  balances: z.array(accountBody.shape.balances.element.extend({ asset_type: z.string(), selling_liabilities: z.string().optional() })),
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
  timeoutMs?: number | undefined;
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

/** The account's trustline to an asset, if it has one. */
function trustlineOf(account: z.infer<typeof accountBody>, asset: Asset) {
  return account.balances.find((b) => b.asset_code === asset.getCode() && b.asset_issuer === asset.getIssuer());
}

/** How much more of an asset a trustline can receive: its limit, less what it holds and what its offers may buy. */
function roomIn(line: z.infer<typeof accountBody>["balances"][number]): bigint {
  return parseUsdc(line.limit ?? "0") - parseUsdc(line.balance) - parseUsdc(line.buying_liabilities ?? "0");
}

/** The XLM an account can spend on fees, in stroops: the network refuses a fee that would touch the reserve or its offers. */
function spendableXlm(account: z.infer<typeof ownAccountBody>): bigint {
  const native = account.balances.find((b) => b.asset_type === "native");
  if (!native) return 0n;
  const entries = 2 + account.subentry_count + account.num_sponsoring - account.num_sponsored;
  // XLM has 7 decimals, the same as the internal unit.
  return parseUsdc(native.balance) - parseUsdc(native.selling_liabilities ?? "0") - BigInt(entries) * BASE_RESERVE_STROOPS;
}

/**
 * True when Horizon answered with the account as it was before `previous`, which already reached a ledger. The
 * network would refuse a payout signed with that old sequence number, and the queue would wait until it expires.
 */
function isBehind(own: z.infer<typeof ownAccountBody>, account: string, previous: string, now: Date): boolean {
  const last = new Transaction(previous, TESTNET_NETWORK_PASSPHRASE);
  // A server never lags this long. An older one says nothing: a testnet reset, for example, starts sequences again.
  const isRecent = Number(last.timeBounds?.maxTime ?? 0) * 1000 + EXPIRY_MARGIN_MS > now.getTime();
  return isRecent && last.source === account && BigInt(own.sequence) < BigInt(last.sequence);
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
  const horizon = createHorizonClient(options.horizonUrl, options.fetch, options.timeoutMs);
  const now = options.now ?? (() => new Date());

  return {
    async prepare({ asset: assetId, amount, destination }, previous) {
      if (destination.address === account) throw new Error("The payout destination is CapiPay's own account");
      const asset = assetOf(assetId);
      // Known failures are found here: a transaction that fails on the network still costs its fee.
      const receiver = await horizon.get(`/accounts/${destination.address}`, accountBody).catch((error: unknown) => {
        // Both are about this address alone: only this payout is affected, not the queue.
        if (error instanceof HorizonError && error.status === 404) throw new Error("The payout destination does not exist on the network");
        if (error instanceof HorizonError && error.status === 400) throw new Error("The payout destination address is rejected by Horizon");
        throw error;
      });
      const trustline = trustlineOf(receiver, asset);
      if (!trustline) throw new Error(`The payout destination has no trustline to ${asset.getCode()}`);
      if (trustline.is_authorized !== true) throw new Error(`The payout destination is not authorized to hold ${asset.getCode()}`);
      if (roomIn(trustline) < amount) throw new Error(`The payout destination's ${asset.getCode()} trustline limit is too low for this payout`);
      const own = await horizon.get(`/accounts/${account}`, ownAccountBody);
      if (previous !== null && isBehind(own, account, previous, now())) {
        throw new PaymentSourceError("Horizon is behind the last payout: signing waits until it catches up", null);
      }
      if (parseUsdc(trustlineOf(own, asset)?.balance ?? "0") < amount)
        throw new Error(`CapiPay does not hold enough ${asset.getCode()} to send this payout`);
      // Without the fee the network refuses the transaction, and one that is signed holds the queue until it expires.
      // No payout can be sent until the account gets XLM, so the whole queue waits, not just this payout.
      if (spendableXlm(own) < BigInt(MAX_FEE_STROOPS)) {
        throw new PaymentSourceError("CapiPay does not hold enough XLM to pay the network fee", null);
      }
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
      // Horizon is busy: the loop waits as long as it asks. The transaction is stored, so `outcome` still decides.
      if (res.status === 429 || res.status === 503) throw horizonError(res);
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
