/** Six digits. Not one digit repeated, and not the two sequences that everybody tries first. */
export const isAcceptablePin = (pin: string): boolean => /^\d{6}$/.test(pin) && !/^(\d)\1{5}$/.test(pin) && pin !== "123456" && pin !== "654321";

export type HashPin = (memberId: string, pin: string) => Promise<string>;

/**
 * There are only a million PINs, so any hash of one is guessed at once by whoever reads the table.
 * The key lives outside the database, and without it the hash says nothing.
 */
export function createPinHasher(secret: string): HashPin {
  const encoder = new TextEncoder();
  return async (memberId, pin) => {
    const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`${memberId}:${pin}`)));
    return Array.from(mac, (byte) => byte.toString(16).padStart(2, "0")).join("");
  };
}
