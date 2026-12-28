import { SESSION_STATUSES } from "@capipay/domain";
import { agrees } from "./agreement";
import type { PublicSession } from "./session";

export type FailureReason = "not_found" | "link_inactive" | "rate_limited" | "unavailable";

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
  /** The server's time, as far as its answers tell. */
  now(): number;
}

const REASONS: Record<number, FailureReason> = { 404: "not_found", 410: "link_inactive", 429: "rate_limited" };
const TIMEOUT_MS = 10_000;
/** The `date` header has whole seconds: a smaller difference between the clocks means nothing. */
const CLOCK_TOLERANCE_MS = 3000;

const hasStrings = (value: unknown, keys: string[]): value is Record<string, string> =>
  typeof value === "object" && value !== null && keys.every((key) => typeof (value as Record<string, unknown>)[key] === "string");

function parseSession(body: unknown): PublicSession | null {
  if (!hasStrings(body, ["id", "status", "amount", "paid_total", "currency", "expires_at"])) return null;
  if (!(SESSION_STATUSES as readonly string[]).includes(body.status!) || Number.isNaN(Date.parse(body.expires_at!))) return null;
  const { instructions } = body as { instructions?: unknown };
  if (instructions !== null) {
    if (!hasStrings(instructions, ["network", "destination", "muxed_destination", "amount", "asset_code", "asset_issuer", "memo", "sep7_uri"])) return null;
  }
  return body as unknown as PublicSession;
}

export function createApi(
  send: (url: string, init?: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
  clock: () => number = Date.now,
): Api {
  // Kept from the first answer, so the countdown does not jump between answers.
  let offset: number | null = null;

  async function request(method: string, path: string): Promise<PublicSession> {
    let res: Response;
    let body: unknown;
    try {
      res = await send(`/v1/public/${path}`, { method, cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
      body = res.ok ? await res.json() : null;
    } catch {
      throw new ApiFailure("unavailable");
    }
    const session = res.ok ? parseSession(body) : null;
    if (session === null) throw new ApiFailure(REASONS[res.status] ?? "unavailable");
    if (!agrees(session)) throw new ApiFailure("unavailable", true);
    const serverTime = Date.parse(res.headers.get("date") ?? "");
    if (offset === null && !Number.isNaN(serverTime)) {
      const difference = serverTime - clock();
      offset = Math.abs(difference) < CLOCK_TOLERANCE_MS ? 0 : difference;
    }
    return session;
  }

  return {
    openLink: (linkId) => request("POST", `payment_links/${linkId}/sessions`),
    getSession: async (sessionId) => {
      const session = await request("GET", `checkout_sessions/${sessionId}`);
      if (session.id !== sessionId) throw new ApiFailure("unavailable", true);
      return session;
    },
    now: () => clock() + (offset ?? 0),
  };
}
