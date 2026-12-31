import { expect, test } from "bun:test";
import { DICTS, errorText } from "../src/i18n";
import { chargeOf, inviteToken, pageOf, sectionOf, sectionsFor, tabsOf } from "../src/route";

test("each role lands on a page that it can use", () => {
  expect([pageOf("/", "owner"), pageOf("/", "manager"), pageOf("/", "cashier")]).toEqual(["home", "charge", "charge"]);
  expect([pageOf("/team", "owner"), pageOf("/team", "manager"), pageOf("/links", "cashier")]).toEqual(["team", "charge", "charge"]);
  expect(pageOf("/nothing", "owner")).toBe("home");
  expect([pageOf("/charge/cs_abc", "cashier"), chargeOf("/charge/cs_abc"), chargeOf("/charge"), chargeOf("/charge/x")]).toEqual([
    "charge",
    "cs_abc",
    null,
    null,
  ]);
});

test("the menu has a few sections, and each role sees only its own", () => {
  expect(sectionsFor("owner")).toEqual(["home", "charge", "sales", "products", "settings"]);
  expect(sectionsFor("manager")).toEqual(["charge", "sales", "products", "settings"]);
  expect(sectionsFor("cashier")).toEqual(["charge", "sales", "settings"]);
});

test("related pages share a section", () => {
  expect([sectionOf("links"), sectionOf("reports"), sectionOf("wallet")]).toEqual(["charge", "sales", "settings"]);
  expect(tabsOf("settings", "owner")).toEqual(["stores", "team", "wallet", "account"]);
  expect([tabsOf("settings", "cashier"), tabsOf("sales", "cashier")]).toEqual([["account"], ["sales"]]);
  // Old addresses still open their page.
  expect(["/links", "/reports", "/stores", "/team", "/account"].map((path) => pageOf(path, "owner"))).toEqual([
    "links",
    "reports",
    "stores",
    "team",
    "account",
  ]);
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
