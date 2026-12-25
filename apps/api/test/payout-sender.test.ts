import { expect, test } from "bun:test";
import { PaymentSourceError } from "@capipay/domain";
import type { PayoutStep } from "../src/payouts";
import { PayoutSender } from "../src/payout-sender";
import worker from "../src/index";

function setup(step: () => Promise<PayoutStep>, env = { PAYOUT_SECRET: "set" }) {
  const data = new Map<string, unknown>();
  let alarm: number | null = null;
  const storage = {
    get: async (key: string) => data.get(key),
    put: async (key: string, value: unknown) => void data.set(key, value),
    getAlarm: async () => alarm,
    setAlarm: async (at: number) => void (alarm = at),
  };
  const sender = new PayoutSender({ storage }, env, { step, now: () => 1000 });
  return { sender, alarm: () => alarm, data };
}

async function quiet<T>(fn: () => Promise<T>): Promise<T> {
  const original = console.error;
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.error = original;
  }
}

test.each([["idle", 15_000], ["sent", 5_000], ["waiting", 5_000], ["confirmed", 250], ["retry", 250]] as const)(
  "after %p the next step comes in %p ms",
  async (step, delay) => {
    const s = setup(async () => step);
    await s.sender.alarm();
    expect(s.alarm()).toBe(1000 + delay);
  },
);

test("errors back off, honor Retry-After and never stop the loop", async () => {
  let error: Error = new Error("db down");
  const s = setup(async () => {
    throw error;
  });
  await quiet(() => s.sender.alarm());
  expect(s.alarm()).toBe(11_000);
  await quiet(() => s.sender.alarm());
  expect(s.alarm()).toBe(21_000);
  error = new PaymentSourceError("slow down", 90);
  await quiet(() => s.sender.alarm());
  expect(s.alarm()).toBe(91_000);
});

test("a step that works clears the failures, so the next error starts the backoff again", async () => {
  let fail = true;
  const s = setup(async () => {
    if (fail) throw new Error("db down");
    return "idle";
  });
  await quiet(() => s.sender.alarm());
  await quiet(() => s.sender.alarm());
  fail = false;
  await s.sender.alarm();
  fail = true;
  await quiet(() => s.sender.alarm());
  expect(s.alarm()).toBe(11_000);
});

test("ensure starts a stopped loop and leaves a scheduled one alone", async () => {
  const s = setup(async () => "idle");
  expect((await s.sender.fetch(new Request("https://sender/ensure"))).status).toBe(200);
  expect(s.alarm()).toBe(1000);
  await s.sender.alarm();
  await s.sender.fetch(new Request("https://sender/ensure"));
  expect(s.alarm()).toBe(16_000);
  expect((await s.sender.fetch(new Request("https://sender/other"))).status).toBe(404);
});

test("without the key the loop idles instead of failing", async () => {
  let alarm = 0;
  const storage = { get: async () => undefined, put: async () => {}, getAlarm: async () => null, setAlarm: async (at: number) => void (alarm = at) };
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
  try {
    await new PayoutSender({ storage }, {}, { now: () => 1000 }).alarm();
  } finally {
    console.error = original;
  }
  expect(alarm).toBe(16_000);
  expect(lines.join()).toContain("PAYOUT_SECRET is not set");
});

test("the cron starts the sender only when the payout key is set", async () => {
  const calls: string[] = [];
  const namespace = (name: string) => ({
    idFromName: (id: string) => id,
    get: (id: unknown) => ({ fetch: async () => (calls.push(`${name}:${String(id)}`), Response.json({ ok: true })) }),
  });
  const env = { PAYMENT_WATCHER: namespace("watcher"), PAYOUT_SENDER: namespace("sender") };
  await worker.scheduled({}, env);
  expect(calls).toEqual(["watcher:testnet"]);
  await worker.scheduled({}, { ...env, PAYOUT_SECRET: "set" });
  expect(calls).toEqual(["watcher:testnet", "watcher:testnet", "sender:testnet"]);
  await expect(worker.scheduled({}, { PAYMENT_WATCHER: namespace("watcher"), PAYOUT_SECRET: "set" })).rejects.toThrow(/PAYOUT_SENDER/);
});
