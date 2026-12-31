import {
  memoReference,
  parseUsdc,
  PaymentSourceError,
  STELLAR_NATIVE_ASSET,
  stellarAssetId,
  type IncomingPayment,
  type NetworkId,
  type PaymentReference,
  type PaymentSource,
} from "@capipay/domain";
import { z } from "zod";

/**
 * Horizon answered with an error status, or with a body that is not the expected shape (then `detail` says
 * where). `retryAfterSeconds` comes from its Retry-After header, if any.
 */
export class HorizonError extends PaymentSourceError {
  constructor(
    readonly status: number,
    retryAfterSeconds: number | null,
    detail?: string,
  ) {
    super(detail === undefined ? `Horizon answered ${status}` : `Horizon answered ${status}: ${detail}`, retryAfterSeconds);
    this.name = "HorizonError";
  }
}

const ledgers = z.object({
  _embedded: z.object({ records: z.array(z.object({ paging_token: z.string(), closed_at: z.string() })).min(1) }),
});

const record = z.object({
  id: z.string(),
  paging_token: z.string(),
  type: z.string(),
  created_at: z.string(),
  transaction_hash: z.string(),
  transaction_successful: z.boolean(),
  // payment and path payments
  to: z.string().optional(),
  to_muxed_id: z.string().optional(),
  amount: z.string().optional(),
  asset_type: z.string().optional(),
  asset_code: z.string().optional(),
  asset_issuer: z.string().optional(),
  // create_account
  account: z.string().optional(),
  starting_balance: z.string().optional(),
  // account_merge
  into: z.string().optional(),
  into_muxed_id: z.string().optional(),
  transaction: z.object({ memo_type: z.string(), memo: z.string().optional() }),
});

const payments = z.object({ _embedded: z.object({ records: z.array(record) }) });

const effects = z.object({
  _embedded: z.object({
    records: z.array(z.object({ type: z.string(), account: z.string().optional(), amount: z.string().optional() })),
  }),
});

const singleLedger = z.object({ closed_at: z.string() });

/** A paging token holds the ledger sequence above this many bits. */
const LEDGER_SHIFT = 32n;
/** Up to this many ledgers, about a minute, a cursor ahead is read as an instance of Horizon running behind. */
const LAG_LEDGERS = 12n;

type HorizonRecord = z.infer<typeof record>;

const PAYMENT_TYPES = new Set(["payment", "path_payment_strict_receive", "path_payment_strict_send"]);

function referenceOf(r: HorizonRecord): PaymentReference | null {
  // The ID inside a muxed address (`M...`) is the session's memo. It counts over the memo of the transaction, which
  // the payer can fill with anything.
  const muxedId = r.to_muxed_id ?? r.into_muxed_id;
  if (muxedId !== undefined) return memoReference(BigInt(muxedId));
  const { memo_type: type, memo } = r.transaction;
  if (type === "none" || memo === undefined) return null;
  if (type === "id") return memoReference(BigInt(memo));
  // A payer can put a NUL in a text memo. Postgres cannot store one, and the failed insert would make the watcher
  // read the same page forever. The original memo stays on the network, under the transaction hash.
  if (type === "text" || type === "hash" || type === "return") return { type: `memo_${type}`, value: memo.replaceAll("\0", "\ufffd") };
  return null;
}

/** How long Horizon may take to answer. It holds a submission until the transaction is in a ledger, so this is not short. */
const REQUEST_TIMEOUT_MS = 30_000;

export type HorizonFetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface HorizonClient {
  /** Reads and checks a resource. Any failure is a PaymentSourceError; an error status is a HorizonError. */
  get<T extends z.ZodType>(path: string, schema: T): Promise<z.infer<T>>;
  post(path: string, body: URLSearchParams): Promise<Response>;
}

/** The error of an answer with an error status, with the wait it asks for. */
export function horizonError(res: Response): HorizonError {
  const retryAfter = Number(res.headers.get("retry-after"));
  return new HorizonError(res.status, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null);
}

export function createHorizonClient(horizonUrl: string, fetcher?: HorizonFetch, timeoutMs = REQUEST_TIMEOUT_MS): HorizonClient {
  const base = horizonUrl.replace(/\/$/, "");
  const doFetch = fetcher ?? ((url: string, init?: RequestInit) => fetch(url, init));

  async function request(path: string, init: RequestInit): Promise<Response> {
    try {
      return await doFetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      throw new PaymentSourceError(`Horizon could not be reached: ${String(error)}`, null);
    }
  }

  return {
    async get(path, schema) {
      const res = await request(path, { headers: { accept: "application/hal+json" } });
      if (!res.ok) throw horizonError(res);
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        throw new HorizonError(res.status, null, `${path} did not return JSON`);
      }
      const parsed = schema.safeParse(body);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new HorizonError(res.status, null, `unexpected response from ${path} at ${issue?.path.join(".") || "(root)"}: ${issue?.message}`);
      }
      return parsed.data;
    },
    post: (path, body) => request(path, { method: "POST", body }),
  };
}

/** The newest ledger this Horizon has read. */
export async function latestLedger(horizon: HorizonClient): Promise<{ paging_token: string; closed_at: string }> {
  return (await horizon.get("/ledgers?order=desc&limit=1", ledgers))._embedded.records[0]!;
}

export interface HorizonOptions {
  /** The network this Horizon serves. */
  network: NetworkId;
  horizonUrl: string;
  /** The receiving account: only operations into it are returned. */
  account: string;
  fetch?: HorizonFetch;
}

/** Reads payments into the receiving account from Horizon, oldest first. */
export function createHorizonSource(options: HorizonOptions): PaymentSource {
  const horizon = createHorizonClient(options.horizonUrl, options.fetch);
  const { get } = horizon;

  /** An account merge record has no amount; the credit to the account is in its effects. */
  async function mergedAmount(operationId: string): Promise<bigint> {
    const page = await get(`/operations/${operationId}/effects?limit=50`, effects);
    const credit = page._embedded.records.find((e) => e.type === "account_credited" && e.account === options.account);
    if (!credit?.amount) throw new Error(`account_merge ${operationId} has no credit to the receiving account`);
    return parseUsdc(credit.amount);
  }

  async function toIncoming(r: HorizonRecord): Promise<IncomingPayment | null> {
    const common = {
      network: options.network,
      operationId: r.id,
      transactionHash: r.transaction_hash,
      successful: r.transaction_successful,
      reference: referenceOf(r),
      settledAt: new Date(r.created_at),
    };
    if (PAYMENT_TYPES.has(r.type) && r.to === options.account && r.amount !== undefined) {
      const asset =
        r.asset_type === "native" || r.asset_code === undefined || r.asset_issuer === undefined
          ? STELLAR_NATIVE_ASSET
          : stellarAssetId({ code: r.asset_code, issuer: r.asset_issuer });
      return { ...common, asset, amount: parseUsdc(r.amount) };
    }
    if (r.type === "create_account" && r.account === options.account && r.starting_balance !== undefined) {
      return { ...common, asset: STELLAR_NATIVE_ASSET, amount: parseUsdc(r.starting_balance) };
    }
    if (r.type === "account_merge" && r.into === options.account) {
      return { ...common, asset: STELLAR_NATIVE_ASSET, amount: await mergedAmount(r.id) };
    }
    // Outgoing operations and Soroban transfers (out of scope in week 1).
    return null;
  }

  /** When a ledger closed, or null if it is older than the history this Horizon keeps. */
  async function closedAt(sequence: bigint): Promise<Date | null> {
    try {
      return new Date((await get(`/ledgers/${sequence}`, singleLedger)).closed_at);
    } catch (error) {
      if (error instanceof HorizonError && error.status === 410) return null;
      // Anything else, a missing ledger included, is not proof of its age: guessing could skip payments.
      throw error;
    }
  }

  /**
   * The cursor of the last ledger closed before `since`, so every payment from that time on comes after it.
   * A binary search: about 25 requests however long the watcher was away. If Horizon keeps nothing that old,
   * it is the start of the history.
   */
  async function cursorBefore(since: Date, newest: bigint): Promise<string> {
    let low = 0n;
    let high = newest;
    let found = "0";
    while (low < high) {
      const middle = (low + high + 1n) / 2n;
      const closed = await closedAt(middle);
      if (closed === null || closed < since) {
        low = middle;
        // Its last possible token: past everything in this ledger, and never read as ahead of the network.
        if (closed !== null) found = (((middle + 1n) << LEDGER_SHIFT) - 1n).toString();
      } else {
        high = middle - 1n;
      }
    }
    return found;
  }

  /** A cursor past the newest ledger reads empty pages forever, as after a network reset or with another Horizon. */
  function assertNotAhead(cursor: string, newest: bigint): void {
    const ahead = (BigInt(cursor) >> LEDGER_SHIFT) - newest;
    if (ahead <= 0n) return;
    const advice =
      ahead <= LAG_LEDGERS
        ? "Horizon is running behind, and the watcher tries again"
        : "the network was reset or Horizon changed, and a maintainer must move the cursor back";
    throw new PaymentSourceError(`The cursor ${cursor} is ${ahead} ledgers ahead of the newest one: ${advice}`, null);
  }

  return {
    async fetchPayments(cursor, limit, since = null) {
      // The newest ledger is read first: once the page below is not full, every payment up to it has been seen.
      const ledger = await latestLedger(horizon);
      const newest = BigInt(ledger.paging_token) >> LEDGER_SHIFT;
      if (cursor !== null) assertNotAhead(cursor, newest);
      const start = cursor ?? (since === null ? ledger.paging_token : await cursorBefore(since, newest));
      const query = `cursor=${encodeURIComponent(start)}&order=asc&limit=${limit}&join=transactions`;
      const records = (await get(`/accounts/${options.account}/payments?${query}`, payments))._embedded.records;
      const incoming: IncomingPayment[] = [];
      for (const r of records) {
        const payment = await toIncoming(r);
        if (payment) incoming.push(payment);
      }
      const last = records.at(-1);
      return {
        payments: incoming,
        rawCount: records.length,
        nextCursor: last?.paging_token ?? start,
        watermark: new Date(last && records.length >= limit ? last.created_at : ledger.closed_at),
      };
    },
  };
}
