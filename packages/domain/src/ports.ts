import type { IncomingPayment } from "./reconcile";
import type { PayoutDestination } from "./stellar";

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
  /**
   * `cursor` null with `since` null starts from the newest block or ledger: payments made before the watcher existed
   * are not replayed. With `since`, it starts early enough to return every payment settled at or after that time,
   * so a lost cursor skips nothing. A cursor ahead of the network is a PaymentSourceError.
   */
  fetchPayments(cursor: string | null, limit: number, since?: Date | null): Promise<PaymentPage>;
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

/** One payout to send. */
export interface PayoutOrder {
  id: string;
  asset: string;
  /** Net amount in 7-decimal units. */
  amount: bigint;
  destination: PayoutDestination;
}

/** A signed transaction, ready to send as many times as needed: the network accepts it at most once. */
export interface PreparedPayout {
  transactionHash: string;
  envelope: string;
  /** The network never accepts it after this time. */
  validUntil: Date;
}

export type PayoutOutcome =
  | { kind: "confirmed" }
  /** The network processed it and no money moved. */
  | { kind: "failed"; error: string }
  /** It is not there and its deadline is well past in network time, so it can never be accepted. */
  | { kind: "expired" }
  /** Not there yet: it may still arrive. */
  | { kind: "unknown" };

/** Sends payouts on one network. */
export interface PayoutChannel {
  /**
   * Builds and signs the transaction. Sends nothing. `previous` is the envelope of the last payout that reached the
   * network, to notice a source that has not seen it yet.
   * Throws a PaymentSourceError when no payout can be signed right now, because the network cannot be read or trusted
   * or CapiPay cannot pay its fee: every payout waits a moment.
   * Any other error is about this payout: only it waits, for longer each time.
   */
  prepare(order: PayoutOrder, previous: string | null): Promise<PreparedPayout>;
  /** Sends it. Returning says nothing about the result: only `outcome` does. */
  submit(envelope: string): Promise<void>;
  /** What the network says. Anything but certainty is `unknown`, because `failed` and `expired` allow paying again. */
  outcome(prepared: PreparedPayout): Promise<PayoutOutcome>;
}

/** Hands deliveries to the workers that send them. A delivery may arrive more than once. */
export interface WebhookQueue {
  enqueue(deliveryIds: string[]): Promise<void>;
}

/** One signed webhook to post. */
export interface WebhookRequest {
  /** The same on every attempt, so the receiver can ignore repeats. */
  messageId: string;
  url: string;
  secret: string;
  payload: string;
}

/** `responseStatus` is null exactly when `error` says why there was no answer. */
export type WebhookResponse =
  | { responseStatus: number; error: null }
  | { responseStatus: null; error: "timeout" | "connection_failed" | "invalid_url" };

export interface WebhookSender {
  send(request: WebhookRequest): Promise<WebhookResponse>;
}
