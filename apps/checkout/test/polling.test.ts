import { describe, expect, test } from "bun:test";
import { nextDelay, watchSession, type Timers } from "../src/polling";
import { ApiFailure } from "../src/api";
import type { PublicSession } from "../src/session";
import { NOW, session } from "./fixtures";

describe("nextDelay", () => {
  test("asks every 3 to 5 seconds while a payment can arrive", () => {
    for (const view of ["waiting", "partial", "checking", "late"] as const) {
      expect(nextDelay({ view, failures: 0, rateLimited: false, random: 0 })).toBe(3000);
      expect(nextDelay({ view, failures: 0, rateLimited: false, random: 1 })).toBe(5000);
    }
  });
  test("keeps looking for a late payment, slowly, and stops once the session is settled", () => {
    expect(nextDelay({ view: "expired", failures: 0, rateLimited: false, random: 0 })).toBe(30_000);
    for (const view of ["paid", "refunded"] as const) {
      expect(nextDelay({ view, failures: 0, rateLimited: false, random: 0 })).toBeNull();
    }
  });
  test("waits longer after each failure, and longer still after a 429, up to a minute", () => {
    const after = (failures: number, rateLimited: boolean) => nextDelay({ view: "waiting", failures, rateLimited, random: 0 });
    expect([1, 2, 3, 4, 5, 50].map((n) => after(n, false))).toEqual([5000, 10_000, 20_000, 40_000, 60_000, 60_000]);
    expect([1, 2, 3, 50].map((n) => after(n, true))).toEqual([15_000, 30_000, 60_000, 60_000]);
  });
});

describe("watchSession", () => {
  /** Runs timers by hand and records every delay asked for. */
  function harness(answers: (PublicSession | Error)[]) {
    const delays: number[] = [];
    let pending: (() => void) | null = null;
    const timers: Timers = {
      set: (run, delay) => (delays.push(delay), (pending = run), 1),
      clear: () => (pending = null),
      now: () => NOW,
      random: () => 0,
    };
    const seen: (PublicSession | "offline")[] = [];
    let calls = 0;
    const watcher = watchSession({
      load: async () => {
        const answer = answers[calls++]!;
        if (answer instanceof Error) throw answer;
        return answer;
      },
      onSession: (s) => seen.push(s),
      onFailure: () => seen.push("offline"),
      timers,
    });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    const tick = async () => (pending?.(), (pending = null), await settle());
    return { watcher, delays, seen, settle, tick, calls: () => calls, waiting: () => pending !== null };
  }

  test("follows a session until it is paid, then stops asking", async () => {
    const paid = session({ status: "paid", instructions: null });
    const h = harness([session(), paid]);
    h.watcher.start();
    await h.settle();
    await h.tick();
    expect(h.seen).toEqual([session(), paid]);
    expect(h.waiting()).toBe(false);
  });

  test("backs off on a 429 and returns to the normal pace after an answer", async () => {
    const h = harness([session(), new ApiFailure("rate_limited"), new ApiFailure("rate_limited"), session()]);
    h.watcher.start();
    await h.settle();
    for (let i = 0; i < 3; i++) await h.tick();
    expect(h.delays).toEqual([3000, 15_000, 30_000, 3000]);
  });

  test("stops when the session does not exist", async () => {
    const h = harness([new ApiFailure("not_found")]);
    h.watcher.start();
    await h.settle();
    expect(h.waiting()).toBe(false);
  });

  test("asks at once when the buyer comes back, but not while backing off or already asking", async () => {
    const h = harness([session(), session(), new ApiFailure("rate_limited"), session()]);
    h.watcher.start();
    h.watcher.wake();
    expect(h.calls()).toBe(1);
    await h.settle();
    h.watcher.wake();
    await h.settle();
    expect(h.calls()).toBe(2);
    await h.tick();
    h.watcher.wake();
    await h.settle();
    expect(h.calls()).toBe(3);
  });

  test("an answer that arrives after stopping is ignored", async () => {
    const h = harness([session()]);
    h.watcher.start();
    h.watcher.stop();
    await h.settle();
    expect(h.seen).toEqual([]);
    expect(h.waiting()).toBe(false);
  });
});
