import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import { memoReference } from "@capipay/domain";
import { settleReviewedSession } from "../scripts/settle-session";
import { ACCEPTED_TOKENS, STELLAR_TESTNET } from "../src/networks";
import { processPage } from "../src/payment-processing";
import { createPaymentRepository } from "../src/payment-repository";
import { useApi } from "./api";
import { hasDatabase } from "./db";

const USDC = ACCEPTED_TOKENS[0]!.asset;
const usdc = (cents: number) => BigInt(cents) * 100_000n;
let op = 0;

describe.skipIf(!hasDatabase)("settle-session", () => {
  const { db, call, newMerchant } = useApi();
  // settleSession logs every session it cannot settle, and these tests start from one.
  let log: ReturnType<typeof spyOn>;
  beforeAll(() => void (log = spyOn(console, "error").mockImplementation(() => {})));
  afterAll(() => log.mockRestore());

  async function session() {
    const { account, api_key } = await newMerchant();
    const s = (await call("POST", "/v1/checkout_sessions", api_key, { amount: "10.00" })).body;
    const id = s.id as string;
    /** A payment the watcher records today: with its ledger entries. */
    const pay = async (cents: number) => {
      op += 1;
      await processPage(
        { network: STELLAR_TESTNET, payments: createPaymentRepository(db.sql()), accepted: ACCEPTED_TOKENS },
        {
          payments: [
            {
              network: STELLAR_TESTNET,
              operationId: `settle-${op}`,
              transactionHash: `tx${op}`,
              successful: true,
              asset: USDC,
              amount: usdc(cents),
              reference: memoReference(BigInt(s.memo)),
              settledAt: new Date(),
            },
          ],
          nextCursor: "x",
          watermark: new Date(0),
        },
      );
    };
    /** A first part recorded by a Worker older than the ledger. `stored: false` leaves out the payment itself too. */
    const payWithoutLedger = async (cents: number, { stored = true } = {}) => {
      op += 1;
      if (stored) {
        await db.sql()`
          insert into payments (id, network, operation_id, transaction_hash, session_id, asset, amount, settled_at)
          values (${`pay_old_${op}`}, ${STELLAR_TESTNET}, ${`settle-${op}`}, ${`tx${op}`}, ${id}, ${USDC}, ${usdc(cents).toString()}, now())
        `;
      }
      await db.sql()`update checkout_sessions set status = 'partially_paid', paid_total = paid_total + ${usdc(cents).toString()} where id = ${id}`;
      return `pay_old_${op}`;
    };
    const payouts = async () => [...(await db.sql()`select gross::text, fee::text, net::text, status from payouts where session_id = ${id}`)];
    return { id, accountId: account.id as string, pay, payWithoutLedger, payouts };
  }

  /** Paid in full, 4.00 of it missing from the ledger. */
  async function waiting() {
    const s = await session();
    const missing = await s.payWithoutLedger(400);
    await s.pay(600);
    expect(await s.payouts()).toEqual([]);
    return { ...s, missing };
  }

  const settled = [{ gross: usdc(1000).toString(), fee: usdc(10).toString(), net: usdc(990).toString(), status: "pending" }];
  const settle = (id: string, write = true) => settleReviewedSession(db.sql(), id, { write });

  /** Every row the script could touch. */
  const everything = async () =>
    JSON.stringify([
      await db.sql()`select * from ledger_transactions order by id`,
      await db.sql()`select * from ledger_entries order by id`,
      await db.sql()`select * from payouts order by id`,
      await db.sql()`select * from settlement_failures order by session_id`,
      await db.sql()`select * from checkout_sessions order by id`,
    ]);

  const owed = async (account: string, owner: string) => {
    const [row] =
      await db.sql()`select coalesce(-sum(amount), 0)::text as owed from ledger_entries where account = ${account} and owner_id = ${owner}`;
    return BigInt(row!.owed);
  };

  /** The query of docs/runbooks/manual-settlement.md, read from there so the two cannot drift apart. */
  async function listed(): Promise<string[]> {
    const runbook = await Bun.file(join(import.meta.dir, "../../../docs/runbooks/manual-settlement.md")).text();
    const query = /```sql\r?\n([\s\S]*?)```/.exec(runbook)![1]!;
    return (await db.sql().unsafe(query)).map((row) => row.session_id as string);
  }

  test("adds the missing receipt and creates the payout, and the ledger adds up to zero", async () => {
    const s = await waiting();
    const report = await settle(s.id);
    expect(report.receipts).toEqual([{ paymentId: s.missing, network: STELLAR_TESTNET, asset: USDC, amount: usdc(400) }]);
    expect(report.payouts).toEqual([{ network: STELLAR_TESTNET, asset: USDC, gross: usdc(1000), fee: usdc(10), net: usdc(990) }]);
    expect(await s.payouts()).toEqual(settled);
    expect(await owed("session_held", s.id)).toBe(0n);
    expect(await owed("merchant_payable", s.accountId)).toBe(usdc(990));
    const unbalanced = await db.sql()`select transaction_id from ledger_entries group by 1 having sum(amount) <> 0`;
    expect([...unbalanced]).toEqual([]);
  });

  test("without `write` it reports the same and changes nothing", async () => {
    const s = await waiting();
    const before = await everything();
    const preview = await settle(s.id, false);
    expect(await everything()).toBe(before);
    expect(preview).toEqual(await settle(s.id));
  });

  test("the excess paid by the buyer stays held", async () => {
    const s = await session();
    await s.payWithoutLedger(400);
    await s.pay(850);
    await settle(s.id);
    expect(await s.payouts()).toEqual(settled);
    expect(await owed("session_held", s.id)).toBe(usdc(250));
  });

  test("a second run is refused and leaves one payout", async () => {
    const s = await waiting();
    await settle(s.id);
    const before = await everything();
    await expect(settle(s.id)).rejects.toThrow(/already has a payout/);
    await expect(settle(s.id, false)).rejects.toThrow(/already has a payout/);
    expect(await everything()).toBe(before);
  });

  test("two runs at once create one payout", async () => {
    const s = await waiting();
    let runs: Promise<PromiseSettledResult<unknown>[]>;
    // Holds the session until both runs wait for it, so they really overlap.
    await db.sql().begin(async (tx) => {
      await tx`select 1 from checkout_sessions where id = ${s.id} for update`;
      runs = Promise.allSettled([settle(s.id), settle(s.id)]);
      const [me] = await tx`select pg_backend_pid() as pid`;
      for (let i = 0; ; i++) {
        const [row] =
          await db.sql()`select count(*)::int as n from pg_stat_activity where ${me!.pid}::int = any(pg_blocking_pids(pid)) or wait_event = 'tuple'`;
        if (row!.n >= 2) break;
        if (i === 200) throw new Error("The two runs never waited for the session");
        await Bun.sleep(10);
      }
    });
    const results = await runs!;
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(String(results.find((r) => r.status === "rejected")!.reason)).toContain("already has a payout");
    expect(await s.payouts()).toEqual(settled);
  });

  test("a session that still holds less than its amount is refused with the reason, and nothing is written", async () => {
    const s = await session();
    await s.payWithoutLedger(100);
    await s.payWithoutLedger(300, { stored: false });
    await s.pay(600);
    const before = await everything();
    await expect(settle(s.id)).rejects.toThrow(/holds 7\.00 of 10\.00/);
    expect(await everything()).toBe(before);
  });

  test("refuses a session that is unknown, not paid, already settled or not marked for review", async () => {
    await expect(settle("cs_nope")).rejects.toThrow(/not found/);
    const open = await session();
    await open.pay(400);
    await expect(settle(open.id)).rejects.toThrow(/is partially_paid, not paid/);
    const normal = await session();
    await normal.pay(1000);
    await expect(settle(normal.id)).rejects.toThrow(/already has a payout/);
    // Paid before the ledger existed: whether it was paid out by hand is not known here.
    const old = await session();
    await old.payWithoutLedger(1000);
    await db.sql()`update checkout_sessions set status = 'paid' where id = ${old.id}`;
    await expect(settle(old.id)).rejects.toThrow(/not marked for review/);
  });

  test("the runbook query lists a session until it is settled", async () => {
    const s = await waiting();
    expect(await listed()).toContain(s.id);
    await settle(s.id);
    expect(await listed()).not.toContain(s.id);
  });

  test("the command only writes with --write, and fails without a stack trace", async () => {
    const s = await waiting();
    const [row] = await db.sql()`select current_schema() as schema`;
    const url = new URL(process.env.TEST_DATABASE_URL!);
    url.searchParams.set("search_path", row!.schema);
    const run = async (...args: string[]) => {
      const p = Bun.spawn([process.execPath, "run", join(import.meta.dir, "../scripts/settle-session.ts"), ...args], {
        env: { ...process.env, DATABASE_URL: url.href },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      return { out, err, code };
    };
    const preview = await run(s.id);
    expect(preview).toMatchObject({ code: 0, err: "" });
    expect(preview.out).toContain("Nothing was written");
    expect(preview.out).toContain("net 9.90");
    expect(await s.payouts()).toEqual([]);

    expect((await run(s.id, "--wriet")).code).toBe(1);
    expect(await s.payouts()).toEqual([]);

    const written = await run(s.id, "--write");
    expect(written).toMatchObject({ code: 0, err: "" });
    expect(await s.payouts()).toEqual(settled);

    const again = await run(s.id, "--write");
    expect(again).toEqual({ code: 1, out: "", err: `Session ${s.id} already has a payout\n` });
  }, 20_000);
});
