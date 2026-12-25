import type { IncomingPayment } from "./reconcile";

/** A page of final payments to CapiPay on one network, oldest first. */
export type PaymentPage = {
  payments: IncomingPayment[];
  /**
   * How many records the source read to build this page, before dropping the ones that are not payments
   * to CapiPay. A page is full when this reaches the requested limit. Defaults to `payments.length`.
   */
  rawCount?: number;
  /** Where the next page starts. Store it only after the page is committed. */
  nextCursor: string;
  /**
   * Every payment the network settled at or before this time is in this page or an earlier one.
   * The expiry sweep uses it instead of the wall clock, so a payment not read yet is never late.
   */
  watermark: Date;
};

/** Reads the payments of one network. It only returns payments that are final there: they are never taken back. */
export interface PaymentSource {
  /** `cursor` null starts from the newest block or ledger: payments made before the watcher existed are not replayed. */
  fetchPayments(cursor: string | null, limit: number): Promise<PaymentPage>;
}

/** A source could not be read. `retryAfterSeconds` is how long the provider asked to wait, if it did. */
export class PaymentSourceError extends Error {
  constructor(
    message: string,
    readonly retryAfterSeconds: number | null,
  ) {
    super(message);
    this.name = "PaymentSourceError";
  }
}

export interface Clock {
  now(): Date;
}
