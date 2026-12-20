import { isValidAccountId } from "@capipay/domain";
import { z } from "zod";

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
  HORIZON_URL?: string | undefined;
  PAYMENT_WATCHER?: WatcherNamespace | undefined;
}

/** The Durable Object namespace binding of the payment watcher, as far as the Worker uses it. */
export interface WatcherNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(url: string): Promise<Response> };
}

export interface Config {
  databaseUrl: string;
  /** Null when admin access is disabled: missing or shorter than 32 characters. Admin requests then fail. */
  adminToken: string | null;
  /** The public key of CapiPay's testnet receiving account. Its secret is never given to the Worker. */
  receivingAccount: string;
  /** Opening a payment link: 10 a minute per IP and link. */
  openLinkLimiter: RateLimiter;
  /** The public checkout view: 60 a minute per IP. */
  checkoutLimiter: RateLimiter;
  /** Horizon for the watcher. Testnet unless HORIZON_URL says otherwise. */
  horizonUrl: string;
}

const DEFAULT_HORIZON_URL = "https://horizon-testnet.stellar.org";

const MIN_ADMIN_TOKEN_LENGTH = 32;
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
  return {
    databaseUrl: url.data,
    adminToken: token !== undefined && token.length >= MIN_ADMIN_TOKEN_LENGTH ? token : null,
    receivingAccount,
    openLinkLimiter: limiter(bindings.OPEN_LINK_LIMITER, "OPEN_LINK_LIMITER"),
    checkoutLimiter: limiter(bindings.CHECKOUT_LIMITER, "CHECKOUT_LIMITER"),
    horizonUrl: parseHorizonUrl(bindings.HORIZON_URL ?? DEFAULT_HORIZON_URL),
  };
}
