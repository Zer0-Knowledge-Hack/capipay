import { verifyWithJwks } from "hono/jwt";
import { z } from "zod";

export interface GooglePerson {
  /** Google's ID of the person. The only claim that never changes hands. */
  sub: string;
  email: string;
  name: string;
}

/** Who a credential belongs to, or null when it is not valid. Throws only when Google's keys cannot be read. */
export type VerifyGoogle = (credential: string, nonce: string) => Promise<GooglePerson | null>;

type Keys = NonNullable<Parameters<typeof verifyWithJwks>[1]["keys"]>;
export type GoogleKey = Keys[number] & { kid: string };
export type GoogleKeys = () => Promise<GoogleKey[]>;

const KEYS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const KEYS_TIMEOUT_MS = 5000;
const ISSUERS = ["https://accounts.google.com", "accounts.google.com"];

const keysSchema = z.object({ keys: z.array(z.looseObject({ kid: z.string() })).min(1) });

const claimsSchema = z.object({
  iss: z.enum(ISSUERS),
  aud: z.string(),
  nonce: z.string(),
  exp: z.number(),
  sub: z.string().min(1),
  email: z.string().min(1),
  email_verified: z.union([z.literal(true), z.literal("true")]),
  name: z.string().trim().optional(),
});

const requestKeys = () => fetch(KEYS_URL, { signal: AbortSignal.timeout(KEYS_TIMEOUT_MS) });

/** Reads Google's public keys and keeps them for as long as the answer allows. */
export function createGoogleKeys(request: () => Promise<Response> = requestKeys, now: () => number = Date.now): GoogleKeys {
  let kept: { keys: GoogleKey[]; until: number } | null = null;
  return async () => {
    if (kept && now() < kept.until) return kept.keys;
    const res = await request();
    if (!res.ok) throw new Error(`Google's keys answered ${res.status}`);
    const keys = keysSchema.parse(await res.json()).keys as GoogleKey[];
    const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get("cache-control") ?? "")?.[1] ?? 0);
    kept = { keys, until: now() + maxAge * 1000 };
    return keys;
  };
}

/** Shared by every request of the same Worker instance. They are public keys. */
export const googleKeys = createGoogleKeys();

export function createGoogleIdentity(clientId: string, keys: GoogleKeys): VerifyGoogle {
  return async (credential, nonce) => {
    const current = await keys();
    let payload: unknown;
    try {
      // `iat` is not checked: Google's clock may be slightly ahead, and `exp` already bounds the credential.
      payload = await verifyWithJwks(credential, { keys: current, allowedAlgorithms: ["RS256"], verification: { iat: false } });
    } catch {
      return null;
    }
    const claims = claimsSchema.safeParse(payload);
    if (!claims.success || claims.data.aud !== clientId || claims.data.nonce !== nonce) return null;
    const { sub, email, name } = claims.data;
    return { sub, email, name: name || email };
  };
}
