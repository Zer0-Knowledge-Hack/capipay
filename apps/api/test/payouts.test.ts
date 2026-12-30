import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { memoReference, PaymentSourceError, type PayoutChannel, type PayoutOrder, type PayoutOutcome, type PreparedPayout } from "@capipay/domain";
import type { Sql } from "postgres";
import { ACCEPTED_TOKENS, STELLAR_TESTNET } from "../src/networks";
import { processPage } from "../src/payment-processing";
import { createPaymentRepository } from "../src/payment-repository";
import { createPayoutRepository } from "../src/payout-repository";
import { retryDelayMs, runPayoutStep } from "../src/payouts";
import { ADDRESS, useApi } from "./api";
import { hasDatabase } from "./db";

test("the retry delay doubles from 30 s up to one hour", () => {
  expect([1, 2, 3, 7, 8, 50].map(retryDelayMs)).toEqual([30_000, 60_000, 120_000, 1_920_000, 3_600_000, 3_600_000]);
});

/** A network whose result the test decides. It records what was signed and what was sent. */
function fakeChannel() {
  const signed: PayoutOrder[] = [];
  const sent: string[] = [];
  /** The previous transaction each `prepare` was given. */
  const previous: (string | null)[] = [];
  const state = { outcome: { kind: "unknown" } as PayoutOutcome, submitError: null as Error | null };
  const channel: PayoutChannel = {
    async prepare(order, last): Promise<PreparedPayout> {
      signed.push(order);
      previous.push(last);
      const n = `${order.id}-${signed.length}`;
      return { transactionHash: `hash-${n}`, envelope: `envelope-${n}`, validUntil: new Date(Date.now() + 120_000) };
    },
    async submit(envelope) {
      sent.push(envelope);
      if (state.submitError) throw state.submitError;
    },
    outcome: async () => state.outcome,
  };
  return { channel, signed, sent, previous, state };
}

describe.skipIf(!hasDatabase)("payout engine", () => {
  const { db, call, newMerchant } = useApi();
  let op = 0;
  const logs: string[] = [];
  const original = console.error;
  beforeAll(() => {
    console.error = (...args: unknown[]) => void logs.push(args.map(String).join(" "));
  });
  afterAll(() => {
    console.error = original;
  });
  beforeEach(async () => {
    // Each test owns the queue: earlier payouts wait far in the future.
    await db.sql()`update payout_attempts set outcome = 'expired' where outcome is null`;
    await db.sql()`update payouts set status = 'pending', next_attempt_at = 'infinity' where status <> 'confirmed'`;
  });

  async function paid() {
    const { account, api_key } = await newMerchant();
    const s = (await call("POST", "/v1/checkout_sessions", api_key, { amount: "10.00" })).body;
    op += 1;
    const payment = {
      network: STELLAR_TESTNET,
      operationId: `payout-${op}`,
      transactionHash: "tx",
      successful: true,
      asset: ACCEPTED_TOKENS[0]!.asset,
      amount: 100_000_000n,
      reference: memoReference(BigInt(s.memo)),
      settledAt: new Date(),
    };
    await processPage(
      { network: STELLAR_TESTNET, payments: createPaymentRepository(db.sql()), accepted: ACCEPTED_TOKENS },
      { payments: [payment], nextCursor: "x", watermark: new Date(0) },
    );
    const read = async () => (await db.sql()`select id, status, attempts, last_error, next_attempt_at from payouts where session_id = ${s.id}`)[0]!;
    const attempts = async () =>
      (await db.sql()`select outcome from payout_attempts where payout_id = ${(await read()).id} order by created_at`).map((a) => a.outcome);
    const owed = async () =>
      (
        await db.sql()`select coalesce(-sum(amount), 0)::text as owed from ledger_entries where account = 'merchant_payable' and owner_id = ${account.id}`
      )[0]!.owed;
    const dueNow = async () => void (await db.sql()`update payouts set next_attempt_at = now() where session_id = ${s.id}`);
    return { accountId: account.id as string, read, attempts, owed, dueNow };
  }

  const step = (channel: PayoutChannel) => runPayoutStep({ network: STELLAR_TESTNET, payouts: createPayoutRepository(db.sql()), channel });

  test("sends the net amount to the merchant's address, then confirms it in the ledger", async () => {
    const p = await paid();
    const f = fakeChannel();
    expect(await step(f.channel)).toBe("sent");
    expect(f.signed).toEqual([
      { id: (await p.read()).id, asset: ACCEPTED_TOKENS[0]!.asset, amount: 99_000_000n, destination: { address: ADDRESS, memo: null } },
    ]);
    expect(await p.read()).toMatchObject({ status: "submitted", attempts: 1 });
    expect(await p.owed()).toBe("99000000");

    f.state.outcome = { kind: "confirmed" };
    expect(await step(f.channel)).toBe("confirmed");
    expect(await p.read()).toMatchObject({ status: "confirmed", last_error: null });
    expect(await p.attempts()).toEqual(["confirmed"]);
    expect(await p.owed()).toBe("0");
    expect(await step(f.channel)).toBe("idle");
    expect(f.signed).toHaveLength(1);
  });

  test("while the result is unknown it only sends the same transaction again", async () => {
    const p = await paid();
    const f = fakeChannel();
    for (let i = 0; i < 4; i++) await step(f.channel);
    expect(f.signed).toHaveLength(1);
    expect(new Set(f.sent).size).toBe(1);
    expect(await p.attempts()).toEqual([null]);
  });

  test("a transaction still missing past its deadline is reported, since it holds the queue", async () => {
    const p = await paid();
    const f = fakeChannel();
    await step(f.channel);
    logs.length = 0;
    await step(f.channel);
    expect(logs).toEqual([]);
    await db.sql()`update payout_attempts set valid_until = now() - interval '1 second' where payout_id = ${(await p.read()).id}`;
    expect(await step(f.channel)).toBe("waiting");
    expect(logs.join()).toContain((await p.read()).id);
    expect(logs.join()).toContain("past its deadline");
  });

  test("a crash while sending leaves the signed transaction stored, and it is never signed again", async () => {
    const p = await paid();
    const f = fakeChannel();
    f.state.submitError = new Error("connection reset");
    await expect(step(f.channel)).rejects.toThrow("connection reset");
    expect((await p.read()).status).toBe("submitted");
    f.state.submitError = null;
    f.state.outcome = { kind: "confirmed" }; // it had arrived after all
    expect(await step(f.channel)).toBe("confirmed");
    expect(f.signed).toHaveLength(1);
    expect(await p.owed()).toBe("0");
  });

  test.each([
    [{ kind: "failed", error: "op_no_trust" }, "failed", "op_no_trust"],
    [{ kind: "expired" }, "expired", "expired before the network accepted it"],
  ] as const)("after %p the payout waits, then a new transaction is signed", async (outcome, stored, error) => {
    const p = await paid();
    const f = fakeChannel();
    await step(f.channel);
    f.state.outcome = outcome;
    expect(await step(f.channel)).toBe("retry");
    const waiting = await p.read();
    expect(waiting).toMatchObject({ status: "pending", last_error: error });
    expect(logs.at(-1)).toContain(error);
    expect(waiting.next_attempt_at.getTime()).toBeGreaterThan(Date.now() + 20_000);
    expect(await p.owed()).toBe("99000000");
    expect(await step(f.channel)).toBe("idle");

    await p.dueNow();
    f.state.outcome = { kind: "unknown" };
    expect(await step(f.channel)).toBe("sent");
    expect(await p.attempts()).toEqual([stored, null]);
    expect(await p.read()).toMatchObject({ status: "submitted", attempts: 2 });
  });

  test("the channel is given the last transaction that reached a ledger, confirmed or failed, and never an expired one", async () => {
    await db.sql()`delete from payout_attempts`;
    const f = fakeChannel();
    for (const outcome of [{ kind: "confirmed" }, { kind: "failed", error: "x" }, { kind: "expired" }, { kind: "confirmed" }] as const) {
      await paid();
      expect(await step(f.channel)).toBe("sent");
      f.state.outcome = outcome;
      await step(f.channel);
    }
    const [first, second] = f.sent;
    expect(f.previous).toEqual([null, first!, second!, second!]);
  });

  test("the last landed transaction is found through an index", async () => {
    await db.sql().begin(async (tx) => {
      // The table is too small for the planner to prefer an index on its own.
      await tx`set local enable_seqscan = off`;
      let plan = "";
      // Explains the query the repository really sends.
      const explain = async (strings: TemplateStringsArray, ...values: string[]) => {
        const query = strings.reduce((text, part, i) => `${text}$${i}${part}`);
        plan = (await tx.unsafe(`explain ${query}`, values)).map((row) => row["QUERY PLAN"]).join("\n");
        return [];
      };
      await createPayoutRepository(explain as unknown as Sql).lastLanded(STELLAR_TESTNET);
      expect(plan).toContain("payout_attempts_landed_idx");
      expect(plan).not.toContain("Sort");
    });
  });

  test("one open attempt blocks every other payout on the network", async () => {
    await paid();
    const second = await paid();
    const f = fakeChannel();
    await step(f.channel);
    await step(f.channel);
    expect(f.signed).toHaveLength(1);
    expect((await second.read()).status).toBe("pending");
  });

  test("two senders running at once send one transaction", async () => {
    await paid();
    await paid();
    const f = fakeChannel();
    // Neither signature returns until both senders are signing: both saw an idle queue, whatever query ran first.
    const bothSigning = Promise.withResolvers<void>();
    let signing = 0;
    const channel: PayoutChannel = {
      ...f.channel,
      async prepare(order, last) {
        const prepared = await f.channel.prepare(order, last);
        if (++signing === 2) bothSigning.resolve();
        await bothSigning.promise;
        return prepared;
      },
    };
    const results = await Promise.all([step(channel), step(channel)]);
    expect(results.sort()).toEqual(["sent", "waiting"]);
    expect(f.signed).toHaveLength(2);
    expect(f.sent).toHaveLength(1);
    expect(await db.sql()`select 1 from payout_attempts where outcome is null`).toHaveLength(1);
  });

  test("two different payouts cannot be open on a network at once", async () => {
    const ids = [(await (await paid()).read()).id, (await (await paid()).read()).id];
    const repo = createPayoutRepository(db.sql());
    const results = await Promise.all(
      ids.map((id) =>
        repo.startAttempt(
          STELLAR_TESTNET,
          { id, asset: ACCEPTED_TOKENS[0]!.asset, amount: 99_000_000n, destination: { address: ADDRESS, memo: null } },
          { transactionHash: `open-${id}`, envelope: `open-${id}`, validUntil: new Date() },
        ),
      ),
    );
    expect(results.sort()).toEqual([false, true]);
  });

  test("a stale result cannot confirm the same attempt twice", async () => {
    const p = await paid();
    const repo = createPayoutRepository(db.sql());
    await step(fakeChannel().channel);
    const attempt = (await repo.openAttempt(STELLAR_TESTNET))!;
    expect(await Promise.all([repo.confirm(attempt), repo.confirm(attempt)])).toContain(false);
    expect(await repo.release(attempt, "expired", "late", 0)).toBe(false);
    expect(await p.read()).toMatchObject({ status: "confirmed" });
    expect(await p.owed()).toBe("0");
  });

  test("a payout that cannot be signed waits, but a network error does not count against it", async () => {
    const p = await paid();
    const f = fakeChannel();
    const failing = (error: Error): PayoutChannel => ({ ...f.channel, prepare: async () => Promise.reject(error) });
    await expect(step(failing(new PaymentSourceError("Horizon answered 503", null)))).rejects.toThrow("503");
    expect(await p.read()).toMatchObject({ status: "pending", attempts: 0 });
    expect(await step(failing(new Error("bad destination")))).toBe("retry");
    expect(await p.read()).toMatchObject({ status: "pending", attempts: 1, last_error: "bad destination" });
    expect(logs.at(-1)).toContain(`${(await p.read()).id} was not paid (attempt 1)`);
    expect(logs.at(-1)).toContain("bad destination");
  });

  test("a merchant without a destination on the network waits and does not block the others", async () => {
    const stuck = await paid();
    await db.sql()`delete from payout_destinations where account_id = ${stuck.accountId}`;
    const other = await paid();
    const f = fakeChannel();
    expect(await step(f.channel)).toBe("retry");
    expect(await stuck.read()).toMatchObject({ status: "pending", attempts: 1, last_error: "no payout destination on this network" });
    expect(await step(f.channel)).toBe("sent");
    expect((await other.read()).status).toBe("submitted");
  });
});
