import { describe, expect, test } from "bun:test";
import { adminTokenMatches, generateApiKey, hashApiKey, isApiKeyFormat, newId, parseBearer } from "../src/auth";

const counting = () => {
  let n = 0;
  return (length: number) => Uint8Array.from({ length }, () => n++ % 256);
};

describe("generateApiKey", () => {
  test("is cpk_test_ plus 52 lowercase base32 characters", () => {
    const key = generateApiKey(counting());
    expect(key).toMatch(/^cpk_test_[a-z2-7]{52}$/);
    expect(isApiKeyFormat(key)).toBe(true);
  });

  test("draws 32 random bytes", () => {
    const lengths: number[] = [];
    generateApiKey((length) => {
      lengths.push(length);
      return new Uint8Array(length);
    });
    expect(lengths).toEqual([32]);
  });

  test("differs for different random bytes", () => {
    expect(generateApiKey(counting())).not.toBe(generateApiKey(() => new Uint8Array(32).fill(9)));
  });
});

test("isApiKeyFormat rejects other shapes", () => {
  expect(isApiKeyFormat(`cpk_live_${"a".repeat(52)}`)).toBe(false);
  expect(isApiKeyFormat(`cpk_test_${"a".repeat(51)}`)).toBe(false);
  expect(isApiKeyFormat(`cpk_test_${"A".repeat(52)}`)).toBe(false);
});

test("hashApiKey is the hex SHA-256 of the key", async () => {
  // SHA-256("abc"), FIPS 180-2 test vector.
  expect(await hashApiKey("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("newId is the prefix plus 26 lowercase base32 characters from 16 random bytes", () => {
  const lengths: number[] = [];
  const id = newId("acct", (length) => {
    lengths.push(length);
    return new Uint8Array(length);
  });
  expect(id).toBe(`acct_${"a".repeat(26)}`);
  expect(lengths).toEqual([16]);
});

describe("parseBearer", () => {
  test("returns the token of a Bearer header", () => {
    expect(parseBearer("Bearer abc")).toBe("abc");
    expect(parseBearer("bearer abc")).toBe("abc");
  });

  test("returns null for a missing or different scheme", () => {
    expect(parseBearer(undefined)).toBeNull();
    expect(parseBearer("Basic abc")).toBeNull();
    expect(parseBearer("Bearer ")).toBeNull();
    expect(parseBearer("Bearer a b")).toBeNull();
  });
});

describe("adminTokenMatches", () => {
  const token = "t".repeat(40);

  test("matches the same token", async () => {
    expect(await adminTokenMatches(token, token)).toBe(true);
  });

  test("rejects a different token, including a prefix of it", async () => {
    expect(await adminTokenMatches(token, "x".repeat(40))).toBe(false);
    expect(await adminTokenMatches(token, token.slice(0, 39))).toBe(false);
  });

  test("fails closed when no admin token is configured", async () => {
    expect(await adminTokenMatches(null, "")).toBe(false);
    expect(await adminTokenMatches(null, token)).toBe(false);
  });

  test("rejects a missing token", async () => {
    expect(await adminTokenMatches(token, null)).toBe(false);
  });
});
