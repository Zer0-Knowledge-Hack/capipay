import { Account, MuxedAccount } from "@stellar/stellar-sdk/base";
import { stellarAssetId, type NetworkId, type StellarAsset, type Token } from "@capipay/domain";
import type { CheckoutSession } from "./session-repository";

export const STELLAR_TESTNET: NetworkId = "stellar:testnet";

/** Circle's USDC on Stellar testnet. The receiving account only trusts this issuer. */
export const TESTNET_USDC: StellarAsset = { code: "USDC", issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5" };

/** Every token CapiPay takes. A new network adds its tokens here and its payment source to the watcher. */
export const ACCEPTED_TOKENS: readonly Token[] = [
  { network: STELLAR_TESTNET, symbol: "USDC", decimals: 7, asset: stellarAssetId(TESTNET_USDC) },
];

/** The `MEMO_ID` that pays this session on Stellar. */
export function stellarMemo(session: CheckoutSession): bigint {
  const reference = session.references.find((r) => r.network === STELLAR_TESTNET && r.type === "memo_id");
  if (!reference) throw new Error(`Session ${session.id} has no Stellar memo`);
  return BigInt(reference.value);
}

/** One `M...` address that holds the account and the session's memo, so a buyer who copies it has no memo to forget. */
export function muxedAddress(account: string, memo: bigint): string {
  return new MuxedAccount(new Account(account, "0"), memo.toString()).accountId();
}
