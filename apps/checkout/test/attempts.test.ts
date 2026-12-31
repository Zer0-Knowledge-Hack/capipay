import { describe, expect, test } from "bun:test";
import { createAttempts, type ExtensionStatus } from "../src/attempts";
import type { PayOutcome } from "../src/extension";

/** Presses with fake wallets. Each payment waits until `finish` says how it ended. */
function buyer(wallets = ["Varial"]) {
  const shown: ExtensionStatus[] = [];
  const paid: string[] = [];
  const ends: ((outcome: PayOutcome | Error) => void)[] = [];
  const attempts = createAttempts((status) => shown.push(status));
  return {
    shown,
    paid,
    dueChanged: attempts.dueChanged,
    press: (name?: string) =>
      attempts.pay(
        wallets.map((w) => ({ name: w })),
        name,
        (wallet) => {
          paid.push(wallet.name);
          return new Promise((resolve, reject) => ends.push((o) => (o instanceof Error ? reject(o) : resolve(o))));
        },
      ),
    finish: async (outcome: PayOutcome | Error) => {
      ends.shift()!(outcome);
      await new Promise((done) => setTimeout(done));
    },
  };
}

describe("paying twice", () => {
  test("two quick presses make one payment", () => {
    const b = buyer();
    b.press();
    b.press();
    b.press("Varial");
    expect(b.paid).toEqual(["Varial"]);
  });

  for (const outcome of ["sent", "unconfirmed"] as const) {
    test(`after "${outcome}", the money may be on its way: pressing again pays nothing`, async () => {
      const b = buyer();
      b.press();
      await b.finish(outcome);
      b.press();
      expect([b.paid.length, b.shown.at(-1)]).toEqual([1, outcome]);
    });

    test(`after "${outcome}", what is left can be paid once the amount due changes`, async () => {
      const b = buyer();
      b.press();
      await b.finish(outcome);
      b.dueChanged();
      expect(b.shown.at(-1)).toBe("idle");
      b.press();
      expect(b.paid).toHaveLength(2);
    });
  }

  test("a change in the amount due does not free a payment that is still open in the wallet", async () => {
    const b = buyer();
    b.press();
    b.dueChanged();
    b.press();
    expect([b.paid.length, b.shown.at(-1)]).toEqual([1, "paying"]);
    await b.finish("sent");
    b.press();
    expect([b.paid.length, b.shown.at(-1)]).toEqual([1, "sent"]);
  });
});

test("when nothing was sent, the buyer can press again", async () => {
  for (const outcome of ["declined", "wrong_network", "no_funds", "failed"] as const) {
    const b = buyer();
    b.press();
    await b.finish(outcome);
    expect(b.shown.at(-1)).toBe(outcome);
    b.press();
    expect(b.paid).toHaveLength(2);
  }
});

test("a payment that breaks before it is sent ends as failed", async () => {
  const b = buyer();
  b.press();
  await b.finish(new Error("the code did not load"));
  expect(b.shown).toEqual(["paying", "failed"]);
});

test("with several wallets, nothing is paid until one is chosen", () => {
  const b = buyer(["Varial", "Rabet"]);
  b.press();
  b.press("Gone");
  expect([b.paid, b.shown.at(-1)]).toEqual([[], "choosing"]);
  b.press("Rabet");
  b.press("Varial");
  expect(b.paid).toEqual(["Rabet"]);
});
