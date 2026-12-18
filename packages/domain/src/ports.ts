import type { IncomingPayment } from "./reconcile";

/** A page of payments into the receiving account, oldest first. */
export type PaymentPage = {
  payments: IncomingPayment[];
  /** Where the next page starts. Store it only after the page is committed. */
  nextCursor: string | null;
};

/** Reads payments into the receiving account. Horizon first; a Stellar RPC adapter can replace it. */
export interface PaymentSource {
  fetchPayments(cursor: string | null, limit: number): Promise<PaymentPage>;
}

export interface Clock {
  now(): Date;
}
