import { encodeBase32, type RandomBytes } from "@capipay/domain";

const API_KEY_PREFIX = "cpk_test_";
const API_KEY_PATTERN = /^cpk_test_[a-z2-7]{52}$/;

export const randomBytes: RandomBytes = (length) => crypto.getRandomValues(new Uint8Array(length));

/** A public ID: the prefix plus 128 random bits, so IDs cannot be guessed. */
export function newId(prefix: string, random: RandomBytes = randomBytes): string {
  return `${prefix}_${encodeBase32(random(16)).toLowerCase()}`;
}

/** A testnet secret API key: 32 random bytes. Shown once; only its hash is stored. */
export function generateApiKey(random: RandomBytes = randomBytes): string {
  return API_KEY_PREFIX + encodeBase32(random(32)).toLowerCase();
}

export function isApiKeyFormat(key: string): boolean {
  return API_KEY_PATTERN.test(key);
}

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

export async function sha256Hex(text: string): Promise<string> {
  return Array.from(await sha256(text), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const hashApiKey = sha256Hex;

/** 32 random bytes for a cookie, such as the one of a session. */
export const generateToken = (random: RandomBytes = randomBytes): string => encodeBase32(random(32)).toLowerCase();

export const isTokenFormat = (token: string): boolean => /^[a-z2-7]{52}$/.test(token);

export function parseBearer(header: string | undefined): string | null {
  const match = /^Bearer (\S+)$/i.exec(header ?? "");
  return match?.[1] ?? null;
}

/**
 * Compares the configured admin token with the one sent, in constant time: both are hashed
 * first so the comparison never depends on where they differ or on their length.
 * Fails closed when no token is configured.
 */
export async function adminTokenMatches(expected: string | null, provided: string | null): Promise<boolean> {
  if (expected === null || provided === null) return false;
  const [a, b] = await Promise.all([sha256(expected), sha256(provided)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}
