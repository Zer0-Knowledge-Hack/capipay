import { expect, test } from "bun:test";
import { SessionConflict, type NewCheckoutSession, type SessionRepository } from "../src/session-repository";
import { insertSession } from "../src/sessions";

const input = { accountId: "acct_1", storeId: null, paymentLinkId: null, createdBy: null, amount: 10_000_000n, ttlSeconds: 600, idempotency: null };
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

test("draws new references when the first one is taken", async () => {
  const { repo, attempts } = fakeSessions([new SessionConflict("reference")]);
  const session = await insertSession({ sessions: repo, now }, input);
  expect(attempts).toHaveLength(2);
  expect(attempts[0]!.references).not.toEqual(attempts[1]!.references);
  expect(attempts[1]!.references).toEqual([{ network: "stellar:testnet", type: "memo_id", value: expect.stringMatching(/^[1-9]\d*$/) }]);
  expect(session.references).toEqual(attempts[1]!.references);
  expect(session.expiresAt.toISOString()).toBe("2026-12-19T12:10:00.000Z");
});

test("gives up after five taken references", async () => {
  const { repo, attempts } = fakeSessions(Array.from({ length: 5 }, () => new SessionConflict("reference")));
  await expect(insertSession({ sessions: repo, now }, input)).rejects.toThrow(/reference/);
  expect(attempts).toHaveLength(5);
});

test("does not retry other errors", async () => {
  const { repo, attempts } = fakeSessions([new SessionConflict("idempotency_key")]);
  await expect(insertSession({ sessions: repo, now }, input)).rejects.toBeInstanceOf(SessionConflict);
  expect(attempts).toHaveLength(1);
});
