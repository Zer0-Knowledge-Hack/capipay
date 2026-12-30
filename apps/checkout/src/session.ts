import { isOpen, type SessionStatus } from "@capipay/domain";

/** How to pay what is still due, as the public API sends it. */
export interface Instructions {
  network: string;
  /** Needs the memo with it. */
  destination: string;
  /** The same account with the memo inside, for a payment by hand. */
  muxed_destination: string;
  amount: string;
  asset_code: string;
  asset_issuer: string;
  memo: string;
  sep7_uri: string;
}

export interface SoldItem {
  name: string;
  variant_name: string;
  unit_price: string;
  quantity: number;
}

/** A checkout session as the public API sends it. Amounts are decimal strings and are shown as they come. */
export interface PublicSession {
  id: string;
  status: SessionStatus;
  amount: string;
  paid_total: string;
  currency: string;
  expires_at: string;
  instructions: Instructions | null;
  /** What is being bought. Null, or missing in an older API, when it is only an amount. */
  items?: SoldItem[] | null;
}

/** What the page shows. `checking`: the time is up, but a payment sent at the last moment may still appear. */
export type View = "waiting" | "partial" | "checking" | "paid" | "expired" | "late" | "refunded";

export function viewOf(session: PublicSession, now: number): View {
  const { status } = session;
  if (isOpen(status)) {
    if (session.instructions === null || now >= Date.parse(session.expires_at)) return "checking";
    return status === "partially_paid" ? "partial" : "waiting";
  }
  if (status === "late_payment") return "late";
  if (status === "partially_refunded") return "refunded";
  return status as "paid" | "expired" | "refunded";
}

/** Time left as `m:ss`, or `h:mm:ss` from one hour on. Rounded down, so it never promises more than there is. */
export function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  return hours > 0 ? `${hours}:${two(minutes)}:${two(total % 60)}` : `${minutes}:${two(total % 60)}`;
}
