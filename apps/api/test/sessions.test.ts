import { expect, test } from "bun:test";
import { SessionConflict, type NewCheckoutSession, type SessionRepository } from "../src/session-repository";
import { insertSession } from "../src/sessions";

const input = { accountId: "acct_1", storeId: null, paymentLinkId: null, amount: 10_000_000n, ttlSeconds: 600, idempotency: null };
const now = () => new Date("2026-12-19T12:00:00Z");

function fakeSessions(failures: Array<SessionConflict | Error>) {
  const attempts: NewCheckoutSession[] = [];
  const repo = {
    async createSession(s: NewCheckoutSession) {
      attempts.push(s);
      const failure = failures.shift();
      if (failure) throw failure;
      return { ...s, status: "created", paidTotal: 0n, overpaidAmount: 0n, idempotencyFingerprint: null };
    },
  } as unknown as SessionRepository;
  return { repo, attempts };
}

test("draws a new memo when the first one is taken", async () => {
  const { repo, attempts } = fakeSessions([new SessionConflict("memo")]);
  const session = await insertSession({ sessions: repo, now }, input);
  expect(attempts).toHaveLength(2);
  expect(attempts[0]!.memo).not.toBe(attempts[1]!.memo);
  expect(session.memo).toBe(attempts[1]!.memo);
  expect(session.expiresAt.toISOString()).toBe("2026-12-19T12:10:00.000Z");
});

test("gives up after five taken memos", async () => {
  const { repo, attempts } = fakeSessions(Array.from({ length: 5 }, () => new SessionConflict("memo")));
  await expect(insertSession({ sessions: repo, now }, input)).rejects.toThrow(/memo/);
  expect(attempts).toHaveLength(5);
});

test("does not retry other errors", async () => {
  const { repo, attempts } = fakeSessions([new SessionConflict("idempotency_key")]);
  await expect(insertSession({ sessions: repo, now }, input)).rejects.toBeInstanceOf(SessionConflict);
  expect(attempts).toHaveLength(1);
});
