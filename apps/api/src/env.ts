import { isValidAccountId } from "@capipay/domain";
import { z } from "zod";
import type { QueueBinding } from "./webhook-queue";

/** The Workers Rate Limiting binding: `success` is false once the key is over its limit. */
export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/** Bindings the Worker receives. Every one is documented in `.dev.vars.example` or `wrangler.jsonc`. */
export interface Bindings {
  DATABASE_URL?: string | undefined;
  ADMIN_TOKEN?: string | undefined;
  HYPERDRIVE?: { connectionString: string } | undefined;
  RECEIVING_ACCOUNT?: string | undefined;
  OPEN_LINK_LIMITER?: RateLimiter | undefined;
  CHECKOUT_LIMITER?: RateLimiter | undefined;
  OPEN_IP_LIMITER?: RateLimiter | undefined;
  LINK_SESSION_LIMITER?: RateLimiter | undefined;
  API_KEY_LIMITER?: RateLimiter | undefined;
  SIGN_IN_LIMITER?: RateLimiter | undefined;
  MEMBER_LIMITER?: RateLimiter | undefined;
  PHOTO_LIMITER?: RateLimiter | undefined;
  GOOGLE_CLIENT_ID?: string | undefined;
  PIN_SECRET?: string | undefined;
  HORIZON_URL?: string | undefined;
  PAYMENT_WATCHER?: AlarmNamespace | undefined;
  PAYOUT_SENDER?: AlarmNamespace | undefined;
  /** Secret seed of RECEIVING_ACCOUNT. Left out of `Config`: only the payout sender reads it. */
  PAYOUT_SECRET?: string | undefined;
  WEBHOOK_QUEUE?: QueueBinding | undefined;
  WEBHOOK_DISPATCHER?: AlarmNamespace | undefined;
}

/** The namespace binding of a Durable Object with an alarm loop, as far as the Worker uses it. */
export interface AlarmNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(url: string, init?: RequestInit): Promise<Response> };
}

export interface Config {
  databaseUrl: string;
  /** Null when admin access is disabled: missing or shorter than 32 characters. Admin requests then fail. */
  adminToken: string | null;
  /** The public key of CapiPay's testnet receiving account. */
  receivingAccount: string;
  /** Opening a payment link: 10 a minute per IP and link. */
  openLinkLimiter: RateLimiter;
  /** Opening any payment link: 30 a minute per IP. */
  openIpLimiter: RateLimiter;
  /** Sessions created from one payment link: 120 a minute in total, whatever the IP. */
  linkSessionLimiter: RateLimiter;
  /**
   * The public checkout view: 60 a minute per IP. A page polling every 3 to 5 seconds uses 12 to 20, which
   * leaves room for a few buyers behind one shared IP.
   */
  checkoutLimiter: RateLimiter;
  /** Requests with an API key, on every merchant route: 30 a minute per IP. */
  apiKeyLimiter: RateLimiter;
  /** Starting and finishing a sign-in: 20 a minute per IP. */
  signInLimiter: RateLimiter;
  /** Requests of a signed-in member: 120 a minute per IP. One screen makes several, and a store shares one IP. */
  memberLimiter: RateLimiter;
  /** Photos of products: 300 a minute per IP. One shop page asks for many. */
  photoLimiter: RateLimiter;
  /** The public ID of the Google client. Null when it is not set: nobody can sign in, and API keys keep working. */
  googleClientId: string | null;
  /** Keys the hashes of the PINs. Null when it is missing or shorter than 32 characters: nobody can use a PIN. */
  pinSecret: string | null;
  /** Horizon for the watcher. Testnet unless HORIZON_URL says otherwise. */
  horizonUrl: string;
  /** The watcher's Durable Object, to move its cursor. */
  paymentWatcher: AlarmNamespace | undefined;
}

const DEFAULT_HORIZON_URL = "https://horizon-testnet.stellar.org";

const MIN_ADMIN_TOKEN_LENGTH = 32;
const MIN_SECRET_LENGTH = 32;
const postgresUrl = z.string().regex(/^postgres(ql)?:\/\/\S+$/);
function parseHorizonUrl(url: string): string {
  if (!/^https:\/\/\S+$/.test(url)) throw new Error("HORIZON_URL must be an https URL");
  return url;
}

function limiter(binding: RateLimiter | undefined, name: string): RateLimiter {
  if (typeof binding?.limit !== "function") throw new Error(`The ${name} rate limiting binding is required`);
  return binding;
}

export function parseEnv(bindings: Bindings): Config {
  const url = postgresUrl.safeParse(bindings.HYPERDRIVE?.connectionString ?? bindings.DATABASE_URL);
  if (!url.success) throw new Error("A Postgres database URL is required (HYPERDRIVE binding or DATABASE_URL)");
  const receivingAccount = bindings.RECEIVING_ACCOUNT ?? "";
  if (!isValidAccountId(receivingAccount)) throw new Error("RECEIVING_ACCOUNT must be a valid Stellar account ID");
  const token = bindings.ADMIN_TOKEN;
  const adminToken = token !== undefined && token.length >= MIN_ADMIN_TOKEN_LENGTH ? token : null;
  if (adminToken === null) {
    console.warn(`ADMIN_TOKEN is missing or shorter than ${MIN_ADMIN_TOKEN_LENGTH} characters: admin requests will be rejected`);
  }
  return {
    databaseUrl: url.data,
    adminToken,
    receivingAccount,
    openLinkLimiter: limiter(bindings.OPEN_LINK_LIMITER, "OPEN_LINK_LIMITER"),
    openIpLimiter: limiter(bindings.OPEN_IP_LIMITER, "OPEN_IP_LIMITER"),
    linkSessionLimiter: limiter(bindings.LINK_SESSION_LIMITER, "LINK_SESSION_LIMITER"),
    checkoutLimiter: limiter(bindings.CHECKOUT_LIMITER, "CHECKOUT_LIMITER"),
    apiKeyLimiter: limiter(bindings.API_KEY_LIMITER, "API_KEY_LIMITER"),
    signInLimiter: limiter(bindings.SIGN_IN_LIMITER, "SIGN_IN_LIMITER"),
    memberLimiter: limiter(bindings.MEMBER_LIMITER, "MEMBER_LIMITER"),
    photoLimiter: limiter(bindings.PHOTO_LIMITER, "PHOTO_LIMITER"),
    googleClientId: bindings.GOOGLE_CLIENT_ID || null,
    pinSecret: (bindings.PIN_SECRET?.length ?? 0) >= MIN_SECRET_LENGTH ? bindings.PIN_SECRET! : null,
    horizonUrl: parseHorizonUrl(bindings.HORIZON_URL ?? DEFAULT_HORIZON_URL),
    paymentWatcher: bindings.PAYMENT_WATCHER,
  };
}
