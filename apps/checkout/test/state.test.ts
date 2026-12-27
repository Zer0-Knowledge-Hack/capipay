import { expect, test } from "bun:test";
import { afterFailure } from "../src/state";
import { session } from "./fixtures";

test("a failure keeps the open session on screen while the page tries again", () => {
  for (const reason of ["unavailable", "rate_limited"] as const) {
    expect(afterFailure(session(), reason)).toEqual({ kind: "session", session: session(), offline: true });
  }
});

test("a session that no longer exists is not kept: the page has stopped asking for it", () => {
  expect(afterFailure(session(), "not_found")).toEqual({ kind: "failed", reason: "not_found", page: "session" });
});

test("without a session there is only the failure to show", () => {
  expect(afterFailure(undefined, "unavailable")).toEqual({ kind: "failed", reason: "unavailable", page: "session" });
});
