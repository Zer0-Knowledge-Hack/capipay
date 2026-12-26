import { describe, expect, test } from "bun:test";
import { SESSION_STATUSES, type SessionStatus } from "@capipay/domain";
import { formatRemaining, viewOf, type View } from "../src/session";
import { NOW, session } from "./fixtures";

describe("viewOf", () => {
  const expected: Record<SessionStatus, View> = {
    created: "waiting",
    pending: "waiting",
    partially_paid: "partial",
    paid: "paid",
    expired: "expired",
    late_payment: "late",
    refunded: "refunded",
    partially_refunded: "refunded",
  };
  for (const status of SESSION_STATUSES) {
    test(`${status} is shown as ${expected[status]}`, () => expect(viewOf(session({ status }), NOW)).toBe(expected[status]));
  }

  test("an open session whose time is up is being checked, not payable, from the exact instant", () => {
    const end = Date.parse(session().expires_at);
    for (const status of ["pending", "partially_paid"] as const) {
      expect(viewOf(session({ status }), end - 1)).not.toBe("checking");
      expect(viewOf(session({ status }), end)).toBe("checking");
    }
  });

  test("an open session without instructions is being checked", () => {
    expect(viewOf(session({ instructions: null }), NOW)).toBe("checking");
  });
});

test("formatRemaining never shows more time than there is", () => {
  // The two clocks differ by a fraction of a second, so a new session can seem to have a bit more than its time.
  expect(formatRemaining(600_900)).toBe("10:00");
  expect(formatRemaining(3_600_900)).toBe("1:00:00");
});

test("formatRemaining counts down to zero and shows hours only when needed", () => {
  expect(formatRemaining(600_000)).toBe("10:00");
  expect(formatRemaining(59_999)).toBe("0:59");
  expect(formatRemaining(9_000)).toBe("0:09");
  expect(formatRemaining(86_400_000)).toBe("24:00:00");
  expect(formatRemaining(-5)).toBe("0:00");
});
