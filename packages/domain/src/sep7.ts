import { DomainError } from "./errors";
import { isValidMemoId } from "./memo";
import { formatUsdc } from "./money";
import type { UsdcAsset } from "./reconcile";
import { isValidAccountId } from "./stellar";

export const TESTNET_NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";

/** A Stellar alphanumeric asset code: 1 to 12 ASCII letters or digits. */
const ASSET_CODE_PATTERN = /^[A-Za-z0-9]{1,12}$/;

/** SEP-7 caps `msg` at 300 characters. */
const MAX_MESSAGE_LENGTH = 300;

export interface PayRequest {
  destination: string;
  amount: bigint;
  asset: UsdcAsset;
  memo: bigint;
  networkPassphrase: string;
  msg?: string;
}

/**
 * A SEP-7 `web+stellar:pay` URI a wallet can open to prefill the payment.
 * Values are percent-encoded with %20 for spaces, which every SEP-7 parser reads.
 */
export function buildPayUri(request: PayRequest): string {
  if (!isValidAccountId(request.destination)) throw new Error("SEP-7 destination must be a valid account ID");
  if (!ASSET_CODE_PATTERN.test(request.asset.code)) {
    throw new DomainError("invalid_asset", "SEP-7 asset code must be 1 to 12 ASCII letters or digits");
  }
  if (!isValidAccountId(request.asset.issuer)) throw new Error("SEP-7 asset issuer must be a valid account ID");
  if (!isValidMemoId(request.memo)) throw new Error("SEP-7 memo must be a valid MEMO_ID");
  if (request.amount <= 0n) throw new Error("SEP-7 amount must be positive");
  if (request.msg !== undefined && request.msg.length > MAX_MESSAGE_LENGTH) {
    throw new Error(`SEP-7 msg is limited to ${MAX_MESSAGE_LENGTH} characters`);
  }
  const params: Array<[string, string]> = [
    ["destination", request.destination],
    ["amount", formatUsdc(request.amount)],
    ["asset_code", request.asset.code],
    ["asset_issuer", request.asset.issuer],
    ["memo", request.memo.toString()],
    ["memo_type", "MEMO_ID"],
    ["network_passphrase", request.networkPassphrase],
  ];
  if (request.msg !== undefined) params.push(["msg", request.msg]);
  return `web+stellar:pay?${params.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("&")}`;
}
