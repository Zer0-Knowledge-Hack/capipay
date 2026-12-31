import { expect, test } from "bun:test";
import { nextCheck } from "../src/follow";

test("a charge is followed until it is paid", () => {
  for (const status of ["created", "pending", "partially_paid"] as const) expect(nextCheck(status)).toBe(4000);
  for (const status of ["paid", "refunded", "partially_refunded"] as const) expect(nextCheck(status)).toBeNull();
});

test("a charge that expired is still followed, because the payment can arrive late", () => {
  for (const status of ["expired", "late_payment"] as const) expect(nextCheck(status)).toBe(15_000);
});
