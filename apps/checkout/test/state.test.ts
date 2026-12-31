import { expect, test } from "bun:test";
import { ApiFailure } from "../src/api";
import { afterFailure, onFailure, type State } from "../src/state";
import { INSTRUCTIONS, session } from "./fixtures";

test("a failure keeps the open session on screen while the page tries again", () => {
  for (const reason of ["unavailable", "rate_limited"] as const) {
    expect(afterFailure(session(), reason)).toEqual({ kind: "session", session: session(), offline: true });
  }
});

test("a session that no longer exists is not kept: the page has stopped asking for it", () => {
  expect(afterFailure(session(), "not_found")).toEqual({ kind: "failed", reason: "not_found", page: "session" });
});

test("a payment whose new details disagree leaves the screen, and losing the connection does not bring it back", () => {
  const open: State = { kind: "session", session: session({ amount: "10.00", instructions: { ...INSTRUCTIONS, amount: "10.00" } }), offline: false };
  const failed: State = { kind: "failed", reason: "unavailable", page: "session" };
  const hidden = onFailure(open, new ApiFailure("unavailable", true));
  expect(hidden).toEqual(failed);
  expect(onFailure(hidden, new ApiFailure("unavailable"))).toEqual(failed);
});

test("an open payment stays when only the connection fails, however many times", () => {
  const offline: State = { kind: "session", session: session(), offline: true };
  const once = onFailure({ kind: "session", session: session(), offline: false }, new ApiFailure("unavailable"));
  expect(once).toEqual(offline);
  expect(onFailure(once, new ApiFailure("rate_limited"))).toEqual(offline);
});

test("without a session there is only the failure to show", () => {
  expect(afterFailure(undefined, "unavailable")).toEqual({ kind: "failed", reason: "unavailable", page: "session" });
});
