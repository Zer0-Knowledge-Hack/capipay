import { buildPayUri, decodeBase32, parseUsdc, TESTNET_NETWORK_PASSPHRASE } from "@capipay/domain";
import type { PublicSession } from "./session";

/** StrKey version byte of a muxed account ("M..."): 12 << 3. */
const MUXED_VERSION = 12 << 3;

/** True if `muxed` is `account` with `memo` inside. The wallet checks the checksum of the address. */
function holdsMemo(muxed: string, account: string, memo: bigint): boolean {
  // Version, 32 bytes of key, 8 of memo (only in `muxed`) and 2 of checksum.
  const m = decodeBase32(muxed);
  const g = decodeBase32(account);
  if (m?.length !== 43 || g?.length !== 35 || m[0] !== MUXED_VERSION) return false;
  return g.subarray(1, 33).every((byte, i) => byte === m[i + 1]) && new DataView(m.buffer).getBigUint64(33) === memo;
}

/**
 * The QR code, the address to copy and the amounts must describe one same payment: a buyer cannot see that they
 * differ, and a payment to the wrong place cannot be undone. The link is built again and must be equal, so it
 * cannot carry anything else, such as a `callback`. If the API adds something to it, publish the checkout first.
 */
export function agrees({ amount, paid_total, instructions }: PublicSession): boolean {
  if (instructions === null) return true;
  try {
    const { destination, muxed_destination, asset_code: code, asset_issuer: issuer } = instructions;
    const due = parseUsdc(instructions.amount);
    const memo = BigInt(instructions.memo);
    const uri = buildPayUri({ destination, amount: due, asset: { code, issuer }, memo, networkPassphrase: TESTNET_NETWORK_PASSPHRASE });
    return (
      instructions.network === "testnet" &&
      due === parseUsdc(amount) - parseUsdc(paid_total) &&
      uri === instructions.sep7_uri &&
      holdsMemo(muxed_destination, destination, memo)
    );
  } catch {
    // An amount, an account or a memo that cannot be read.
    return false;
  }
}
