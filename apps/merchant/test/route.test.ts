import { expect, test } from "bun:test";
import { DICTS, errorText } from "../src/i18n";
import { chargeOf, inviteToken, pageOf } from "../src/route";

test("each role lands on a page that it can use", () => {
  expect([pageOf("/", "owner"), pageOf("/", "manager"), pageOf("/", "cashier")]).toEqual(["home", "charge", "charge"]);
  expect([pageOf("/team", "owner"), pageOf("/team", "manager"), pageOf("/links", "cashier")]).toEqual(["team", "charge", "charge"]);
  expect(pageOf("/nothing", "owner")).toBe("home");
  expect([pageOf("/charge/cs_abc", "cashier"), chargeOf("/charge/cs_abc"), chargeOf("/charge"), chargeOf("/charge/x")]).toEqual(["charge", "cs_abc", null, null]);
});

test("an invitation is read only from its own page", () => {
  expect(inviteToken({ pathname: "/join", hash: "#abc" })).toBe("abc");
  expect(inviteToken({ pathname: "/join", hash: "" })).toBeNull();
  expect(inviteToken({ pathname: "/", hash: "#abc" })).toBeNull();
});

test("an unknown error has a text too", () => {
  for (const t of Object.values(DICTS)) {
    expect(errorText(t, "pin_locked")).toBe(t.errors.pin_locked);
    expect(errorText(t, "new_code")).toBe(t.errors.other);
    expect(errorText(t, "toString")).toBe(t.errors.other);
  }
});
