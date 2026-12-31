import { expect, test } from "bun:test";
import { NOTHING_OPENED_MS, watchWalletOpen } from "../src/wallet";

/** A page and a clock that the test moves by hand. */
function setup() {
  const page = new EventTarget();
  let run: (() => void) | null = null;
  let delay = 0;
  let calls = 0;
  const timers = {
    set: (callback: () => void, ms: number) => {
      run = callback;
      delay = ms;
      return 1;
    },
    clear: () => {
      run = null;
    },
  };
  const stop = watchWalletOpen(page, timers, () => calls++);
  return { page, stop, wait: () => run?.(), calls: () => calls, delay: () => delay };
}

test("tells when the buyer is still on the page after pressing the button", () => {
  const { wait, calls, delay } = setup();
  expect(calls()).toBe(0);
  wait();
  expect(calls()).toBe(1);
  expect(delay()).toBe(NOTHING_OPENED_MS);
});

// A wallet app hides the page. A browser that asks before it opens one only takes the focus.
for (const event of ["blur", "visibilitychange", "pagehide"]) {
  test(`says nothing when the page is left (${event})`, () => {
    const { page, wait, calls } = setup();
    page.dispatchEvent(new Event(event));
    wait();
    expect(calls()).toBe(0);
  });
}

test("says nothing once it is stopped", () => {
  const { stop, wait, calls } = setup();
  stop();
  wait();
  expect(calls()).toBe(0);
});
