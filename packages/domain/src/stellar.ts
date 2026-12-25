import { decodeBase32 } from "./base32";
import { DomainError } from "./errors";

/** StrKey version byte of an ed25519 public key ("G..."): 6 << 3. */
const ACCOUNT_ID_VERSION = 6 << 3;
const ACCOUNT_ID_LENGTH = 56;
const MAX_UINT64 = 2n ** 64n - 1n;
const MAX_TEXT_MEMO_BYTES = 28;

/** CRC16-XModem, the checksum StrKeys carry in their last two bytes (little-endian). */
function crc16(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

/** True for a well-formed Stellar account ID ("G..."): right length, version byte and checksum. */
export function isValidAccountId(address: string): boolean {
  if (address.length !== ACCOUNT_ID_LENGTH) return false;
  const raw = decodeBase32(address);
  if (raw === null || raw.length !== 35 || raw[0] !== ACCOUNT_ID_VERSION) return false;
  const body = raw.subarray(0, 33);
  const checksum = raw[33]! | (raw[34]! << 8);
  return crc16(body) === checksum;
}

/** An asset issued on Stellar. The issuer is part of its identity: anyone can issue a "USDC". */
export interface StellarAsset {
  code: string;
  issuer: string;
}

/** Asset ID of XLM. */
export const STELLAR_NATIVE_ASSET = "native";

/** The asset ID used in `Token.asset` and `IncomingPayment.asset`: `CODE:ISSUER`. */
export function stellarAssetId({ code, issuer }: StellarAsset): string {
  return `${code}:${issuer}`;
}

export type PayoutMemo = { type: "id"; value: string } | { type: "text"; value: string };

export interface PayoutDestination {
  address: string;
  memo: PayoutMemo | null;
}

/** A UTF-16 string with an unpaired surrogate cannot be encoded as UTF-8, so it would not reach the network intact. */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

function parsePayoutMemo(memo: PayoutMemo): PayoutMemo {
  // The input is not trusted to match the type: it can come straight from a request body.
  if (typeof memo?.value !== "string" || (memo.type !== "id" && memo.type !== "text")) {
    throw new DomainError("invalid_memo", "A memo must be an id or a text with a string value");
  }
  if (memo.type === "id") {
    // "0" is accepted on purpose: it is a valid uint64 memo. Only our own session memos reserve 0
    // (see isValidMemoId); a payout memo belongs to the destination, such as an exchange deposit.
    if (!/^(0|[1-9]\d{0,19})$/.test(memo.value) || BigInt(memo.value) > MAX_UINT64) {
      throw new DomainError("invalid_memo", "An id memo must be a whole number from 0 to 2^64 - 1");
    }
    return { type: "id", value: memo.value };
  }
  if (LONE_SURROGATE.test(memo.value)) {
    throw new DomainError("invalid_memo", "A text memo must be valid Unicode");
  }
  const size = new TextEncoder().encode(memo.value).length;
  if (size === 0 || size > MAX_TEXT_MEMO_BYTES) {
    throw new DomainError("invalid_memo", `A text memo must be 1 to ${MAX_TEXT_MEMO_BYTES} bytes`);
  }
  return { type: "text", value: memo.value };
}

/** Validates where a merchant gets paid out: an account ID and, for exchange deposits, a memo. */
export function parsePayoutDestination(input: { address: string; memo?: PayoutMemo | null }): PayoutDestination {
  if (!isValidAccountId(input.address)) {
    throw new DomainError("invalid_address", "The payout address is not a valid Stellar account ID");
  }
  return { address: input.address, memo: input.memo ? parsePayoutMemo(input.memo) : null };
}
