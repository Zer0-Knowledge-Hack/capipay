import { DomainError } from "./errors";
import type { RandomBytes } from "./memo";
import { formatUsdc } from "./money";
import type { SessionStatus } from "./session";

// Signed webhooks in the Standard Webhooks format (https://www.standardwebhooks.com).

const SECRET_PREFIX = "whsec_";
const SECRET_BYTES = 24;

const toBase64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

/** Each status change writes one delivery per endpoint inside the payment's transaction, so their number is capped. */
export const MAX_WEBHOOK_ENDPOINTS = 10;

/** Throws when an account that already has `existing` endpoints cannot add another. */
export function assertWebhookEndpointRoom(existing: number): void {
  if (existing >= MAX_WEBHOOK_ENDPOINTS) {
    throw new DomainError("webhook_endpoint_limit", `An account can have at most ${MAX_WEBHOOK_ENDPOINTS} webhook endpoints`);
  }
}

/** A new signing secret for one endpoint. */
export function generateWebhookSecret(randomBytes: RandomBytes): string {
  return SECRET_PREFIX + toBase64(randomBytes(SECRET_BYTES));
}

/** The `webhook-signature` header value. `timestamp` is in seconds, as in the `webhook-timestamp` header. */
export async function signWebhook(secret: string, messageId: string, timestamp: number, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", fromBase64(secret.slice(SECRET_PREFIX.length)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${messageId}.${timestamp}.${payload}`));
  return `v1,${toBase64(new Uint8Array(signature))}`;
}

export interface SessionStatusChange {
  sessionId: string;
  /** Null for the event that creates the session. */
  from: SessionStatus | null;
  to: SessionStatus;
  at: Date;
  /** Amounts in 7-decimal units, as they are right after the change. */
  amount: bigint;
  paidTotal: bigint;
  overpaidAmount: bigint;
  storeId: string | null;
  paymentLinkId: string | null;
}

/** The body sent for one status change. It is stored as written, so what is signed never varies. */
export function sessionEventPayload(change: SessionStatusChange): string {
  return JSON.stringify({
    type: `checkout_session.${change.to}`,
    timestamp: change.at.toISOString(),
    data: {
      id: change.sessionId,
      status: change.to,
      previous_status: change.from,
      amount: formatUsdc(change.amount),
      paid_total: formatUsdc(change.paidTotal),
      overpaid_amount: formatUsdc(change.overpaidAmount),
      currency: "USDC",
      store_id: change.storeId,
      payment_link_id: change.paymentLinkId,
    },
  });
}

// Delivery limits. Proposed defaults, not a product decision yet: change them here.

/** How long an endpoint has to answer one attempt. */
export const WEBHOOK_TIMEOUT_MS = 10_000;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The wait after each failed attempt. About 45 hours from the first attempt to the last. */
export const WEBHOOK_RETRY_DELAYS_MS: readonly number[] = [
  MINUTE,
  5 * MINUTE,
  30 * MINUTE,
  2 * HOUR,
  6 * HOUR,
  12 * HOUR,
  24 * HOUR,
];

/** The first attempt plus one after each delay. */
export const MAX_WEBHOOK_ATTEMPTS = WEBHOOK_RETRY_DELAYS_MS.length + 1;

export type WebhookAttemptResult = { status: "delivered" } | { status: "failed" } | { status: "pending"; delayMs: number };

/**
 * What one attempt leaves the delivery in. `responseStatus` is null when no answer arrived, and `attempts`
 * counts this one. Only a 2xx delivers it.
 */
export function webhookAttemptResult(responseStatus: number | null, attempts: number): WebhookAttemptResult {
  if (responseStatus !== null && responseStatus >= 200 && responseStatus < 300) return { status: "delivered" };
  const delayMs = WEBHOOK_RETRY_DELAYS_MS[attempts - 1];
  return delayMs === undefined ? { status: "failed" } : { status: "pending", delayMs };
}

const LOCAL_SUFFIXES = ["localhost", "local", "internal", "home.arpa"];

/** IPv4 blocks that are not on the public internet, as [first address, prefix length]. */
const PRIVATE_IPV4: [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  // Multicast and reserved.
  ["224.0.0.0", 3],
];

const ipv4Number = (address: string): number => address.split(".").reduce((sum, part) => sum * 256 + Number(part), 0);

function isPublicHost(host: string): boolean {
  if (host.startsWith("[")) {
    // Only global unicast (2000::/3), without the ranges that embed or tunnel other addresses, or are documentation.
    const [first = "", second = ""] = host.slice(1, -1).split(":");
    const prefix = Number.parseInt(first || "0", 16);
    if (prefix < 0x2000 || prefix > 0x3fff || prefix === 0x2002) return false;
    const next = Number.parseInt(second || "0", 16);
    // Documentation: 3fff::/20 and 2001:db8::/32. Teredo: 2001::/32.
    if (prefix === 0x3fff && next < 0x1000) return false;
    return !(prefix === 0x2001 && (next === 0 || next === 0xdb8));
  }
  // The URL parser already turned every IPv4 form (decimal, hexadecimal, short) into four numbers.
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const address = ipv4Number(host);
    return !PRIVATE_IPV4.some(([start, bits]) => Math.floor(address / 2 ** (32 - bits)) === Math.floor(ipv4Number(start) / 2 ** (32 - bits)));
  }
  const name = host.replace(/\.+$/, "");
  return name.includes(".") && !LOCAL_SUFFIXES.some((suffix) => name === suffix || name.endsWith(`.${suffix}`));
}

/**
 * The normalized URL of a webhook endpoint: `https`, without credentials, to a public host name or address
 * that is not one of the gateway's own hosts, nor a subdomain of one.
 */
export function parseWebhookUrl(input: string, ownHosts: readonly string[] = []): string {
  const reject = (why: string) => new DomainError("invalid_webhook_url", `The webhook URL ${why}`);
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw reject("is not a valid URL");
  }
  if (url.protocol !== "https:") throw reject("must use https");
  if (url.username !== "" || url.password !== "") throw reject("must not carry credentials");
  if (!isPublicHost(url.hostname)) throw reject("must point to a public address");
  // The URL parser already lowercased the host. A trailing dot names the same one.
  const host = url.hostname.replace(/\.+$/, "");
  if (ownHosts.some((own) => host === own || host.endsWith(`.${own}`))) throw reject("must not point to CapiPay itself");
  return url.href;
}
