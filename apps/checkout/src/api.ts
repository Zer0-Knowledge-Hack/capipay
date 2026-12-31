import { SESSION_STATUSES } from "@capipay/domain";
import { agrees } from "./agreement";
import type { Shop } from "./cart";
import type { PublicSession } from "./session";

/** `link_incomplete` comes from the address of the page. The others come from the API. */
export type FailureReason = "link_incomplete" | "not_found" | "link_inactive" | "rate_limited" | "price_changed" | "out_of_stock" | "unavailable";

export class ApiFailure extends Error {
  constructor(
    readonly reason: FailureReason,
    /** The answer arrived, but its payment details contradict each other: what was shown before is not safe either. */
    readonly disagrees = false,
  ) {
    super(reason);
    this.name = "ApiFailure";
  }
}

export interface Api {
  /** Creates a session. Not safe to repeat on its own: every call opens another one. */
  openLink(linkId: string): Promise<PublicSession>;
  getSession(sessionId: string): Promise<PublicSession>;
  getShop(shopId: string): Promise<Shop>;
  /** Opens one payment for the whole cart, or finds the one that the same key opened. The API refuses it when the total is no longer the one the buyer saw. */
  buy(shopId: string, items: { variant_id: string; quantity: number }[], total: string, key: string): Promise<PublicSession>;
  /** The server's time, as far as its answers tell. */
  now(): number;
}

const REASONS: Record<number, FailureReason> = { 404: "not_found", 410: "link_inactive", 429: "rate_limited" };
/** More precise than the status, when the API says one of these. */
const CODES: Record<string, FailureReason> = {
  price_changed: "price_changed",
  out_of_stock: "out_of_stock",
  item_unavailable: "out_of_stock",
};
const TIMEOUT_MS = 10_000;
/** The `date` header has whole seconds: a smaller difference between the clocks means nothing. */
const CLOCK_TOLERANCE_MS = 3000;

const hasStrings = (value: unknown, keys: string[]): value is Record<string, string> =>
  typeof value === "object" && value !== null && keys.every((key) => typeof (value as Record<string, unknown>)[key] === "string");

/** Null when a part is missing. Throws when the payment details contradict each other. */
function parseSession(body: unknown): PublicSession | null {
  if (!hasStrings(body, ["id", "status", "amount", "paid_total", "currency", "expires_at"])) return null;
  if (!(SESSION_STATUSES as readonly string[]).includes(body.status!) || Number.isNaN(Date.parse(body.expires_at!))) return null;
  const { instructions } = body as { instructions?: unknown };
  if (instructions !== null) {
    if (!hasStrings(instructions, ["network", "destination", "muxed_destination", "amount", "asset_code", "asset_issuer", "memo", "sep7_uri"]))
      return null;
  }
  const session = body as unknown as PublicSession;
  if (!agrees(session)) throw new ApiFailure("unavailable", true);
  return session;
}

function parseShop(body: unknown): Shop | null {
  const { store, products } = (body ?? {}) as { store?: unknown; products?: unknown };
  if (!hasStrings(store, ["id", "name", "business"]) || !Array.isArray(products)) return null;
  const variants = products.flatMap((p: { variants?: unknown }) => (Array.isArray(p?.variants) ? p.variants : [null]));
  return variants.every((v) => hasStrings(v, ["id", "price", "list_price"])) ? (body as Shop) : null;
}

export function createApi(
  send: (url: string, init?: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
  clock: () => number = Date.now,
): Api {
  // Kept from the first answer, so the countdown does not jump between answers.
  let offset: number | null = null;

  async function request<T>(method: string, path: string, parse: (body: unknown) => T | null, sent?: unknown, key?: string): Promise<T> {
    let res: Response;
    let body: unknown;
    try {
      const init: RequestInit = { method, cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) };
      if (sent !== undefined)
        Object.assign(init, { headers: { "content-type": "application/json", ...(key && { "idempotency-key": key }) }, body: JSON.stringify(sent) });
      res = await send(`/v1/public/${path}`, init);
      body = res.ok ? await res.json() : await res.json().catch(() => null);
    } catch {
      throw new ApiFailure("unavailable");
    }
    const answer = res.ok ? parse(body) : null;
    if (answer === null) {
      const code = (body as { error?: { code?: string } } | null)?.error?.code;
      throw new ApiFailure((code && CODES[code]) || REASONS[res.status] || "unavailable");
    }
    const serverTime = Date.parse(res.headers.get("date") ?? "");
    if (offset === null && !Number.isNaN(serverTime)) {
      const difference = serverTime - clock();
      offset = Math.abs(difference) < CLOCK_TOLERANCE_MS ? 0 : difference;
    }
    return answer;
  }

  return {
    openLink: (linkId) => request("POST", `payment_links/${linkId}/sessions`, parseSession),
    getSession: async (sessionId) => {
      const session = await request("GET", `checkout_sessions/${sessionId}`, parseSession);
      if (session.id !== sessionId) throw new ApiFailure("unavailable", true);
      return session;
    },
    getShop: (shopId) => request("GET", `shops/${shopId}`, parseShop),
    buy: (shopId, items, total, key) => request("POST", `shops/${shopId}/sessions`, parseSession, { items, expected_total: total }, key),
    now: () => clock() + (offset ?? 0),
  };
}
