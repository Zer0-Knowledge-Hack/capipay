import type { RateLimiter } from "../src/env";

export const RECEIVING = "GBIICWTFCMK3LDHAPIKULJZIRNKSVD43VCIMSNTW5WNKSJNF5ZBOHW2T";

/** Behaves like the Workers Rate Limiting binding: at most `max` calls per key. */
export function fakeLimiter(max = Number.POSITIVE_INFINITY): RateLimiter & { keys: string[] } {
  const counts = new Map<string, number>();
  const keys: string[] = [];
  return {
    keys,
    async limit({ key }) {
      keys.push(key);
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return { success: n <= max };
    },
  };
}
