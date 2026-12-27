import { expect, test } from "bun:test";
import { linkPath, parseRoute, sessionPath } from "../src/route";
import { LINK_ID, SESSION_ID } from "./fixtures";

test("starting again keeps the query of the link, such as its language", () => {
  expect(linkPath(LINK_ID, "?lang=es")).toBe(`/pay/${LINK_ID}?lang=es`);
  expect(linkPath(LINK_ID, "")).toBe(`/pay/${LINK_ID}`);
});

test("the path names a payment link or a session", () => {
  expect(parseRoute(`/pay/${LINK_ID}`)).toEqual({ kind: "link", id: LINK_ID });
  expect(parseRoute(`/pay/${LINK_ID}/`)).toEqual({ kind: "link", id: LINK_ID });
  expect(parseRoute(sessionPath(SESSION_ID))).toEqual({ kind: "session", id: SESSION_ID });
  for (const path of ["/", "/pay", "/pay/cs_1", `/session/${LINK_ID}`, `/pay/${LINK_ID}/x`, "/pay/plink_../../accounts"]) {
    expect(parseRoute(path)).toEqual({ kind: "unknown" });
  }
});
