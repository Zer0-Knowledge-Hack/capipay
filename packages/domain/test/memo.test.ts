import { describe, expect, test } from "bun:test";
import { MAX_MEMO_ID, generateMemoId, isValidMemoId } from "../src";

const fixed =
  (...bytes: number[]) =>
  () =>
    Uint8Array.from(bytes);

describe("generateMemoId", () => {
  test("reads 8 random bytes as a big-endian number", () => {
    expect(generateMemoId(fixed(0, 0, 0, 0, 0, 0, 1, 2))).toBe(258n);
  });

  test("clears the top bit so the memo fits a Postgres bigint", () => {
    const id = generateMemoId(fixed(0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff));
    expect(id).toBe(MAX_MEMO_ID);
    expect(id).toBe(2n ** 63n - 1n);
  });

  test("never returns zero", () => {
    let calls = 0;
    const source = () => (calls++ === 0 ? new Uint8Array(8) : Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 7]));
    expect(generateMemoId(source)).toBe(7n);
    expect(calls).toBe(2);
  });
});

test("generateMemoId rejects a source that does not return 8 bytes", () => {
  expect(() => generateMemoId(fixed(0xff, 0xff))).toThrow();
});

test("isValidMemoId accepts 1 to 2^63 - 1", () => {
  expect(isValidMemoId(1n)).toBe(true);
  expect(isValidMemoId(MAX_MEMO_ID)).toBe(true);
  expect(isValidMemoId(0n)).toBe(false);
  expect(isValidMemoId(MAX_MEMO_ID + 1n)).toBe(false);
});
