import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PaymentPage, PaymentSource } from "@capipay/domain";
import { HorizonError } from "../src/horizon";
import type { ProcessResult } from "../src/payment-processing";
import { createPageGate, PaymentWatcher, runTick, SWEEP_MS, type WatcherState } from "../src/watcher";

const EMPTY: ProcessResult = { applied: 0, unallocated: 0, ignored: 0, duplicates: 0, expired: 0 };
const pageOf = (n: number, nextCursor = "c2", rawCount?: number): PaymentPage => ({
  payments: Array.from({ length: n }, () => ({}) as PaymentPage["payments"][number]),
  ...(rawCount === undefined ? {} : { rawCount }),
  nextCursor,
  watermark: new Date(),
});

/** Runs `fn` while recording what is logged with console.error. */
async function logged(fn: () => Promise<void>): Promise<string[]> {
  const original = console.error;
  const lines: string[] = [];
  console.error = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
  try {
    await fn();
  } finally {
    console.error = original;
  }
  return lines;
}

function deps(fetchPayments: PaymentSource["fetchPayments"], process = async () => EMPTY, watermark: Date | null = null) {
  const calls: Array<[string | null, number]> = [];
  const since: Array<Date | null | undefined> = [];
  return {
    calls,
    since,
    watermark: async () => watermark,
    source: {
      fetchPayments: async (cursor: string | null, limit: number, from?: Date | null) => {
        calls.push([cursor, limit]);
        since.push(from);
        return fetchPayments(cursor, limit);
      },
    },
    process,
  };
}

describe("runTick", () => {
  // Failed ticks log on purpose; keep the test output readable.
  const original = console.error;
  beforeAll(() => {
    console.error = () => {};
  });
  afterAll(() => {
    console.error = original;
  });

  test("reads from the stored cursor, processes the page, then advances the cursor", async () => {
    const order: string[] = [];
    const d = deps(
      async () => (order.push("fetch"), pageOf(1)),
      async () => (order.push("process"), EMPTY),
    );
    const state = await runTick(d, { cursor: "c1", failures: 0 });
    expect(d.calls).toEqual([["c1", 200]]);
    expect(order).toEqual(["fetch", "process"]);
    expect(state).toEqual({ cursor: "c2", failures: 0, delayMs: 5000 });
  });

  test("starts with no cursor so the source begins at the newest ledger", async () => {
    const d = deps(async () => pageOf(0, "ledger-token"));
    expect(await runTick(d, { cursor: null, failures: 0 })).toMatchObject({ cursor: "ledger-token" });
    expect(d.calls[0]?.[0]).toBeNull();
  });

  test("without a cursor, reads from the watermark; with one, the watermark is not used", async () => {
    const watermark = new Date("2026-12-20T03:00:00Z");
    const d = deps(async () => pageOf(0), undefined, watermark);
    await runTick(d, { cursor: null, failures: 0 });
    await runTick(d, { cursor: "c1", failures: 0 });
    expect(d.since).toEqual([watermark, null]);
  });

  test("a full page means a backlog: the next tick comes right away", async () => {
    expect(
      (
        await runTick(
          deps(async () => pageOf(200)),
          { cursor: "c1", failures: 0 },
        )
      ).delayMs,
    ).toBe(250);
  });

  test("a full page of raw records is a backlog even when few of them are payments to us", async () => {
    expect(
      (
        await runTick(
          deps(async () => pageOf(3, "c2", 200)),
          { cursor: "c1", failures: 0 },
        )
      ).delayMs,
    ).toBe(250);
  });

  test("a page with many payments but fewer raw records than the limit is not a backlog", async () => {
    expect(
      (
        await runTick(
          deps(async () => pageOf(200, "c2", 150)),
          { cursor: "c1", failures: 0 },
        )
      ).delayMs,
    ).toBe(5000);
  });

  test("logs an error once consecutive failures reach 5, and not before", async () => {
    const failing = deps(async () => {
      throw new Error("network");
    });
    let state: WatcherState = { cursor: "c1", failures: 0 };
    const alerts: number[] = [];
    for (let i = 1; i <= 6; i++) {
      const lines = await logged(async () => void (state = await runTick(failing, state)));
      if (lines.some((l) => l.includes("watcher is failing"))) alerts.push(i);
    }
    expect(alerts).toEqual([5, 6]);
    const quiet = await logged(
      async () =>
        void (await runTick(
          deps(async () => pageOf(0)),
          { cursor: "c1", failures: 7 },
        )),
    );
    expect(quiet).toEqual([]);
  });

  test("an error keeps the cursor and backs off exponentially up to 60 s", async () => {
    const failing = deps(async () => {
      throw new Error("network");
    });
    let state: WatcherState = { cursor: "c1", failures: 0 };
    const delays: number[] = [];
    for (let i = 0; i < 6; i++) {
      const next = await runTick(failing, state);
      delays.push(next.delayMs);
      state = next;
    }
    expect(delays).toEqual([10_000, 20_000, 40_000, 60_000, 60_000, 60_000]);
    expect(state).toMatchObject({ cursor: "c1", failures: 6 });
  });

  test("a processing error also keeps the cursor, so the page is read again", async () => {
    const d = deps(
      async () => pageOf(1),
      async () => {
        throw new Error("db down");
      },
    );
    expect(await runTick(d, { cursor: "c1", failures: 0 })).toMatchObject({ cursor: "c1", failures: 1 });
  });

  test("Horizon's Retry-After is honored when longer than the backoff", async () => {
    const d = deps(async () => {
      throw new HorizonError(429, 45);
    });
    expect((await runTick(d, { cursor: "c1", failures: 0 })).delayMs).toBe(45_000);
  });

  test("a success after errors resets the backoff", async () => {
    expect(
      await runTick(
        deps(async () => pageOf(0)),
        { cursor: "c1", failures: 4 },
      ),
    ).toMatchObject({ failures: 0, delayMs: 5000 });
  });
});

describe("createPageGate", () => {
  function gate() {
    let now = 1_800_000_000_000;
    const seen: number[] = [];
    const pass = createPageGate(() => now);
    return {
      seen,
      wait: (ms: number) => void (now += ms),
      send: (payments: number) => pass(pageOf(payments), async (page) => void seen.push(page.payments.length)),
    };
  }

  test("the first page reaches the database even when it is empty", async () => {
    const g = gate();
    await g.send(0);
    expect(g.seen).toEqual([0]);
  });

  test("empty pages reach the database once every 30 s, not on every tick", async () => {
    const g = gate();
    for (let i = 0; i < 12; i++) {
      await g.send(0);
      g.wait(5000);
    }
    expect(SWEEP_MS).toBe(30_000);
    expect(g.seen).toEqual([0, 0]);
  });

  test("a page with payments never waits", async () => {
    const g = gate();
    await g.send(0);
    await g.send(1);
    await g.send(2);
    expect(g.seen).toEqual([0, 1, 2]);
  });

  test("a failure is thrown and does not count, so the next empty page tries again", async () => {
    const pass = createPageGate(() => 0);
    let calls = 0;
    const failing = async () => {
      calls++;
      throw new Error("db down");
    };
    await expect(pass(pageOf(0), failing)).rejects.toThrow("db down");
    await expect(pass(pageOf(0), failing)).rejects.toThrow("db down");
    expect(calls).toBe(2);
  });
});

function fakeState(initial: Record<string, unknown> = {}) {
  const data = new Map(Object.entries(initial));
  let alarm: number | null = null;
  return {
    data,
    alarm: () => alarm,
    state: {
      storage: {
        get: async (key: string) => data.get(key),
        put: async (key: string, value: unknown) => void data.set(key, value),
        getAlarm: async () => alarm,
        setAlarm: async (at: number) => void (alarm = at),
      },
    },
  };
}

describe("PaymentWatcher (Durable Object)", () => {
  const now = 1_800_000_000_000;

  test("ensure sets the first alarm only once", async () => {
    const s = fakeState();
    const watcher = new PaymentWatcher(s.state, {}, { tick: async () => ({ cursor: null, failures: 0, delayMs: 5000 }), now: () => now });
    expect((await watcher.fetch(new Request("https://watcher/ensure"))).status).toBe(200);
    expect(s.alarm()).toBe(now);
    await s.state.storage.setAlarm(now + 999);
    await watcher.fetch(new Request("https://watcher/ensure"));
    expect(s.alarm()).toBe(now + 999);
  });

  test("an alarm runs one tick with the stored state, saves the new state and schedules the next", async () => {
    const s = fakeState({ cursor: "c1", failures: 2 });
    const seen: WatcherState[] = [];
    const watcher = new PaymentWatcher(
      s.state,
      {},
      {
        tick: async (state) => (seen.push(state), { cursor: "c9", failures: 0, delayMs: 5000 }),
        now: () => now,
      },
    );
    await watcher.alarm();
    expect(seen).toEqual([{ cursor: "c1", failures: 2 }]);
    expect(s.data.get("cursor")).toBe("c9");
    expect(s.data.get("failures")).toBe(0);
    expect(s.alarm()).toBe(now + 5000);
  });

  test("logs loudly when the cursor is still missing after a successful tick", async () => {
    const s = fakeState();
    const watcher = new PaymentWatcher(s.state, {}, { tick: async () => ({ cursor: null, failures: 0, delayMs: 5000 }), now: () => now });
    const lines = await logged(() => watcher.alarm());
    expect(lines.some((l) => l.includes("cursor is missing"))).toBe(true);
    expect(s.alarm()).toBe(now + 5000);
  });

  test("does not complain about the cursor when a tick succeeded with one", async () => {
    const s = fakeState();
    const watcher = new PaymentWatcher(s.state, {}, { tick: async () => ({ cursor: "c1", failures: 0, delayMs: 5000 }), now: () => now });
    expect(await logged(() => watcher.alarm())).toEqual([]);
  });

  test("an alarm that throws still schedules the next one", async () => {
    const s = fakeState();
    const watcher = new PaymentWatcher(
      s.state,
      {},
      {
        tick: async () => {
          throw new Error("bad config");
        },
        now: () => now,
      },
    );
    const original = console.error;
    console.error = () => {};
    try {
      await watcher.alarm();
    } finally {
      console.error = original;
    }
    expect(s.alarm()).toBe(now + 60_000);
  });
});

describe("moving the watcher's cursor", () => {
  const move = (watcher: PaymentWatcher, cursor: string) =>
    watcher.fetch(new Request("https://watcher/cursor", { method: "POST", body: JSON.stringify({ cursor }) }));
  const idle = async (s: WatcherState) => ({ ...s, delayMs: 5000 });

  test("moves it back and says where it was", async () => {
    const s = fakeState({ cursor: "500" });
    const res = await move(new PaymentWatcher(s.state, {}, { tick: idle }), "100");
    expect(await res.json()).toEqual({ previous: "500", cursor: "100" });
    expect(s.data.get("cursor")).toBe("100");
  });

  test("never moves it forward, which would skip payments", async () => {
    const s = fakeState({ cursor: "500" });
    expect((await move(new PaymentWatcher(s.state, {}, { tick: idle }), "501")).status).toBe(409);
    expect(s.data.get("cursor")).toBe("500");
  });

  test("with no cursor, only accepts 0: any other one could skip payments after the watermark", async () => {
    const s = fakeState();
    const watcher = new PaymentWatcher(s.state, {}, { tick: idle });
    expect((await move(watcher, "100")).status).toBe(409);
    expect(s.data.get("cursor")).toBeUndefined();
    expect(await (await move(watcher, "0")).json()).toEqual({ previous: null, cursor: "0" });
    expect(s.data.get("cursor")).toBe("0");
  });

  test("a tick that was running does not undo the move", async () => {
    const s = fakeState({ cursor: "500" });
    const watcher: PaymentWatcher = new PaymentWatcher(
      s.state,
      {},
      {
        tick: async () => {
          await move(watcher, "100");
          return { cursor: "600", failures: 0, delayMs: 5000 };
        },
        now: () => 0,
      },
    );
    await watcher.alarm();
    expect(s.data.get("cursor")).toBe("100");
    expect(s.alarm()).toBe(5000);
  });
});
