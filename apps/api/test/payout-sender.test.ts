import { describe, expect, test } from "bun:test";
import { PaymentSourceError } from "@capipay/domain";
import { Keypair } from "@stellar/stellar-sdk/base";
import type { PayoutStep } from "../src/payouts";
import { PayoutSender } from "../src/payout-sender";
import type { Bindings } from "../src/env";
import worker from "../src/index";
import { hasDatabase, useTestDatabase } from "./db";

function setup(step: () => Promise<PayoutStep>, env: Bindings = { PAYOUT_SECRET: "set" }) {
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

test("without the key the loop says so once and stops, and ensure starts it again when the key is back", async () => {
  const env: { PAYOUT_SECRET?: string } = {};
  let steps = 0;
  const s = setup(async () => {
    steps++;
    return "idle";
  }, env);
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
  try {
    await s.sender.alarm();
  } finally {
    console.error = original;
  }
  expect(s.alarm()).toBeNull();
  expect(steps).toBe(0);
  expect(lines).toEqual(["PAYOUT_SECRET is not set: payouts are waiting"]);

  env.PAYOUT_SECRET = "set";
  await s.sender.fetch(new Request("https://sender/ensure"));
  expect(s.alarm()).toBe(1000);
  await s.sender.alarm();
  expect(steps).toBe(1);
  expect(s.alarm()).toBe(16_000);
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

test("the cron starts the sender even when the watcher fails, and still reports every failure", async () => {
  let started = 0;
  const namespace = (fetch: () => Promise<Response>) => ({ idFromName: (id: string) => id, get: () => ({ fetch }) });
  const sender = namespace(async () => (started++, Response.json({ ok: true })));
  const down = namespace(async () => new Response("down", { status: 500 }));
  const unreachable = namespace(async () => {
    throw new Error("unreachable");
  });
  const run = (env: Bindings) => worker.scheduled({}, { ...env, PAYOUT_SECRET: "set" });

  await expect(run({ PAYMENT_WATCHER: down, PAYOUT_SENDER: sender })).rejects.toThrow(/PAYMENT_WATCHER loop answered 500/);
  await expect(run({ PAYMENT_WATCHER: unreachable, PAYOUT_SENDER: sender })).rejects.toThrow(/unreachable/);
  await expect(run({ PAYOUT_SENDER: sender })).rejects.toThrow(/PAYMENT_WATCHER/);
  expect(started).toBe(3);
  await expect(run({ PAYMENT_WATCHER: down, PAYOUT_SENDER: unreachable })).rejects.toThrow(/PAYMENT_WATCHER loop answered 500.*unreachable/);
});

/** Runs one alarm with the real step, built from `env`. Returns when the next one comes and what was logged. */
async function liveAlarm(env: Bindings): Promise<{ alarm: number; log: string }> {
  let alarm = 0;
  const storage = { get: async () => undefined, put: async () => {}, getAlarm: async () => null, setAlarm: async (at: number) => void (alarm = at) };
  const lines: string[] = [];
  const { error, warn } = console;
  console.error = console.warn = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
  try {
    await new PayoutSender({ storage }, env, { now: () => 1000 }).alarm();
  } finally {
    Object.assign(console, { error, warn });
  }
  return { alarm, log: lines.join("\n") };
}

const limiter = { limit: async () => ({ success: true }) };
const liveEnv = (account: Keypair, databaseUrl: string): Bindings => ({
  DATABASE_URL: databaseUrl,
  ADMIN_TOKEN: "a".repeat(32),
  RECEIVING_ACCOUNT: account.publicKey(),
  PAYOUT_SECRET: account.secret(),
  OPEN_LINK_LIMITER: limiter,
  OPEN_IP_LIMITER: limiter,
  LINK_SESSION_LIMITER: limiter,
  CHECKOUT_LIMITER: limiter,
  API_KEY_LIMITER: limiter,
  SIGN_IN_LIMITER: limiter,
  MEMBER_LIMITER: limiter,
  PHOTO_LIMITER: limiter,
});

test("with a key that is not the receiving account's, the loop backs off and never logs the key", async () => {
  const wrong = Keypair.random().secret();
  // Nothing listens on this port: the key is refused before the database or the network is used.
  const env = liveEnv(Keypair.random(), "postgres://nobody@127.0.0.1:1/none");
  for (const secret of [wrong, "not-a-seed"]) {
    const { alarm, log } = await liveAlarm({ ...env, PAYOUT_SECRET: secret });
    expect(alarm).toBe(11_000);
    expect(log).toContain("PAYOUT_SECRET must be the secret seed of RECEIVING_ACCOUNT");
    expect(log).not.toContain(secret);
  }
});

describe.skipIf(!hasDatabase)("against Postgres", () => {
  const db = useTestDatabase();

  test("with the right key the real step reads the queue, and idles when it is empty", async () => {
    const [row] = await db.sql()`select current_schema() as schema`;
    const url = new URL(process.env.TEST_DATABASE_URL!);
    url.searchParams.set("search_path", row!.schema);
    expect(await liveAlarm(liveEnv(Keypair.random(), url.href))).toEqual({ alarm: 16_000, log: "" });
  });
});
