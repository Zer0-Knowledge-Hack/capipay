import { expect, test } from "bun:test";
import { findLinkId, linkPath, parseRoute, sessionPath, shopPath } from "../src/route";
import { LINK_ID, SESSION_ID } from "./fixtures";

test("starting again keeps the query of the link, such as its language", () => {
  expect(linkPath(LINK_ID, "?lang=es")).toBe(`/pay/${LINK_ID}?lang=es`);
  expect(linkPath(LINK_ID, "")).toBe(`/pay/${LINK_ID}`);
});

test("the path names a payment link, a shop or a session", () => {
  expect(parseRoute(`/pay/${LINK_ID}`)).toEqual({ kind: "link", id: LINK_ID });
  expect(parseRoute(`/pay/${LINK_ID}/`)).toEqual({ kind: "link", id: LINK_ID });
  expect(parseRoute(sessionPath(SESSION_ID))).toEqual({ kind: "session", id: SESSION_ID });
  expect(parseRoute(shopPath("store_abc234", ""))).toEqual({ kind: "shop", id: "store_abc234" });
  for (const path of [
    "/",
    "/shop/cs_1",
    "/shop/store_a/x",
    "/pay",
    "/pay/cs_1",
    `/session/${LINK_ID}`,
    `/pay/${LINK_ID}/x`,
    "/pay/plink_../../accounts",
  ]) {
    expect(parseRoute(path)).toEqual({ kind: "unknown" });
  }
});

test("a link that lost characters is told apart from an address that is no link at all", () => {
  for (const path of ["/pay/plink_", "/pay/plink_abc", `/pay/${LINK_ID.slice(0, -1)}`, `/pay/${LINK_ID}a`, "/pay/plink_ABC1"]) {
    expect(parseRoute(path)).toEqual({ kind: "incomplete" });
  }
});

test("the end of a sentence that a chat added to the link does not break it", () => {
  for (const end of [".", ",", ")", "!", "?", "/."]) expect(parseRoute(`/pay/${LINK_ID}${end}`)).toEqual({ kind: "link", id: LINK_ID });
});

test("a link that lost characters is still told apart when a chat added the end of a sentence", () => {
  for (const cut of ["/pay/plink_", "/pay/plink_abcde", `/pay/${LINK_ID.slice(0, -1)}`]) {
    for (const end of [".", ",", ";", ":", ")", "!", "?", "...", ").", "/."]) expect(parseRoute(cut + end)).toEqual({ kind: "incomplete" });
  }
  for (const path of ["/pay/plink_abc/x", "/pay/plink_abc./x", "/pay/plink_abc.x"]) expect(parseRoute(path)).toEqual({ kind: "unknown" });
});

test("finds the link in what the buyer pastes, whatever is around it", () => {
  for (const text of [LINK_ID, `https://capipay-checkout.pages.dev/pay/${LINK_ID}`, ` Pay here: https://x.dev/pay/${LINK_ID}?lang=es. Thanks `]) {
    expect(findLinkId(text)).toBe(LINK_ID);
  }
  for (const text of ["", "hello", LINK_ID.slice(0, -1), `${LINK_ID}a`, SESSION_ID]) expect(findLinkId(text)).toBeNull();
});
