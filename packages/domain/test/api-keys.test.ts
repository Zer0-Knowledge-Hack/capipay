import { describe, expect, test } from "bun:test";
import { assertApiKeyRevocable, assertApiKeyRoom, type DomainError, MAX_ACTIVE_API_KEYS } from "../src";

const codeOf = (run: () => void) => {
  try {
    run();
  } catch (error) {
    return (error as DomainError).code;
  }
  return null;
};

describe("API keys", () => {
  test("an account has room up to the limit of active keys", () => {
    expect(codeOf(() => assertApiKeyRoom(MAX_ACTIVE_API_KEYS - 1))).toBeNull();
    expect(codeOf(() => assertApiKeyRoom(MAX_ACTIVE_API_KEYS))).toBe("api_key_limit");
  });

  test("only the last active owner key cannot be revoked", () => {
    expect(codeOf(() => assertApiKeyRevocable("owner", 2))).toBeNull();
    expect(codeOf(() => assertApiKeyRevocable("owner", 1))).toBe("last_owner_key");
    expect(codeOf(() => assertApiKeyRevocable("payments", 1))).toBeNull();
  });
});
