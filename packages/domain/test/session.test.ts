import { describe, expect, test } from "bun:test";
import {
  DEFAULT_SESSION_TTL_SECONDS,
  DomainError,
  SESSION_STATUSES,
  assertTransition,
  canTransition,
  expiresAt,
  isExpiredAt,
  isOpen,
  validateSessionTtl,
} from "../src";

describe("canTransition", () => {
  test.each([
    ["created", "pending"],
    ["created", "expired"],
    ["pending", "paid"],
    ["pending", "partially_paid"],
    ["pending", "expired"],
    ["partially_paid", "paid"],
    ["partially_paid", "expired"],
    ["expired", "late_payment"],
    ["late_payment", "paid"],
    ["paid", "refunded"],
    ["paid", "partially_refunded"],
    ["partially_refunded", "refunded"],
  ] as const)("allows %s → %s", (from, to) => {
    expect(canTransition(from, to)).toBe(true);
  });

  test.each([
    ["created", "paid"],
    ["paid", "pending"],
    ["expired", "paid"],
    ["refunded", "paid"],
    ["late_payment", "expired"],
    ["pending", "pending"],
  ] as const)("rejects %s → %s", (from, to) => {
    expect(canTransition(from, to)).toBe(false);
  });

  test("assertTransition throws a DomainError on an invalid change", () => {
    expect(() => assertTransition("paid", "pending")).toThrow(DomainError);
    expect(() => assertTransition("pending", "paid")).not.toThrow();
  });

  test("refunded is terminal", () => {
    for (const to of SESSION_STATUSES) expect(canTransition("refunded", to)).toBe(false);
  });
});

test("isOpen is true while the session still waits for its amount", () => {
  expect(isOpen("created")).toBe(true);
  expect(isOpen("pending")).toBe(true);
  expect(isOpen("partially_paid")).toBe(true);
  expect(isOpen("paid")).toBe(false);
  expect(isOpen("expired")).toBe(false);
});

describe("session TTL", () => {
  test("defaults to 10 minutes", () => {
    expect(validateSessionTtl(undefined)).toBe(600);
    expect(DEFAULT_SESSION_TTL_SECONDS).toBe(600);
  });

  test("accepts 5 minutes to 24 hours", () => {
    expect(validateSessionTtl(300)).toBe(300);
    expect(validateSessionTtl(86_400)).toBe(86_400);
  });

  test.each([299, 86_401, 600.5, Number.NaN])("rejects %p", (ttl) => {
    expect(() => validateSessionTtl(ttl)).toThrow(DomainError);
  });

  test("a session is expired from its expiry instant on", () => {
    const at = new Date("2026-12-18T10:10:00Z");
    expect(isExpiredAt(at, new Date("2026-12-18T10:09:59.999Z"))).toBe(false);
    expect(isExpiredAt(at, at)).toBe(true);
  });

  test("expiresAt adds the TTL", () => {
    expect(expiresAt(new Date("2026-12-18T10:00:00Z"), 600).toISOString()).toBe("2026-12-18T10:10:00.000Z");
  });
});
