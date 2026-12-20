import { describe, expect, test } from "bun:test";
import { decodeBase32, encodeBase32 } from "../src";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("base32 (RFC 4648, no padding)", () => {
  // RFC 4648 section 10 test vectors, padding removed.
  const vectors: Array<[string, string]> = [
    ["", ""],
    ["f", "MY"],
    ["fo", "MZXQ"],
    ["foo", "MZXW6"],
    ["foob", "MZXW6YQ"],
    ["fooba", "MZXW6YTB"],
    ["foobar", "MZXW6YTBOI"],
  ];

  for (const [plain, encoded] of vectors) {
    test(`encodes ${JSON.stringify(plain)}`, () => {
      expect(encodeBase32(bytes(plain))).toBe(encoded);
    });

    test(`decodes ${JSON.stringify(encoded)}`, () => {
      expect(decodeBase32(encoded)).toEqual(bytes(plain));
    });
  }

  test("round-trips 32 random-looking bytes into 52 characters", () => {
    const input = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) % 256);
    const encoded = encodeBase32(input);
    expect(encoded).toHaveLength(52);
    expect(decodeBase32(encoded)).toEqual(input);
  });

  test("decode returns null for characters outside the alphabet", () => {
    expect(decodeBase32("MZXW1")).toBeNull();
    expect(decodeBase32("mzxw6")).toBeNull();
    expect(decodeBase32("MZXW6=")).toBeNull();
  });
});
