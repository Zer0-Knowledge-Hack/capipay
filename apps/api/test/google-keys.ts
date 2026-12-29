import { sign } from "hono/jwt";
import type { GoogleKey } from "../src/google";

export const CLIENT_ID = "test-client.apps.googleusercontent.com";

/** Stands in for Google: a key pair of its own, and tokens signed with it. */
export async function fakeGoogle(kid = "key-1") {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = async (key: CryptoKey) => ({ ...(await crypto.subtle.exportKey("jwk", key)), kid, alg: "RS256" }) as GoogleKey;
  const [publicKey, privateKey] = await Promise.all([jwk(pair.publicKey), jwk(pair.privateKey)]);
  const credential = (claims: Record<string, unknown> = {}) => {
    const now = Math.floor(Date.now() / 1000);
    const base = {
      iss: "https://accounts.google.com",
      aud: CLIENT_ID,
      sub: "1001",
      email: "ana@example.com",
      email_verified: true,
      name: "Ana Lima",
      iat: now,
      exp: now + 3600,
    };
    return sign({ ...base, ...claims }, privateKey, "RS256");
  };
  return { publicKey, credential };
}
