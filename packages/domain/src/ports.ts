import type { IncomingPayment } from "./reconcile";

/** A page of payments into the receiving account, oldest first. */
export type PaymentPage = {
  payments: IncomingPayment[];
  /**
   * How many records the source read to build this page, before dropping the ones that are not payments
   * into the account. A page is full when this reaches the requested limit. Defaults to `payments.length`.
   */
  rawCount?: number;
  /** Where the next page starts. Store it only after the page is committed. */
  nextCursor: string;
  /**
   * Every payment in a ledger closed at or before this time is in this page or an earlier one.
   * The expiry sweep uses it instead of the wall clock, so a payment not read yet is never late.
   */
  watermark: Date;
};

/** Reads payments into the receiving account. Horizon first; a Stellar RPC adapter can replace it. */
export interface PaymentSource {
  /** `cursor` null starts from the newest ledger: payments made before the watcher existed are not replayed. */
  fetchPayments(cursor: string | null, limit: number): Promise<PaymentPage>;
}

export interface Clock {
  now(): Date;
}
