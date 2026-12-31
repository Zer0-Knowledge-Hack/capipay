export type Route =
  { kind: "link"; id: string } | { kind: "session"; id: string } | { kind: "shop"; id: string } | { kind: "incomplete" } | { kind: "unknown" };

/** What every link ID has after `plink_`: 16 random bytes in base32. */
const LINK_ID = "plink_[a-z2-7]{26}";

/** Chats often take the end of the sentence as part of the link. */
const SENTENCE_END = "[.,;:!?)]*";

/** `/pay/plink_...` and `/shop/store_...` are what a merchant shares. `/session/cs_...` is one attempt to pay. */
export function parseRoute(pathname: string): Route {
  const link = new RegExp(`^/pay/(${LINK_ID})/?${SENTENCE_END}$`).exec(pathname);
  if (link) return { kind: "link", id: link[1]! };
  if (new RegExp(`^/pay/plink_\\w*/?${SENTENCE_END}$`).test(pathname)) return { kind: "incomplete" };
  const session = /^\/session\/(cs_[a-z2-7]+)\/?$/.exec(pathname);
  if (session) return { kind: "session", id: session[1]! };
  const shop = /^\/shop\/(store_[a-z2-7]+)\/?$/.exec(pathname);
  if (shop) return { kind: "shop", id: shop[1]! };
  return { kind: "unknown" };
}

/** The link in a text that the buyer pastes: a whole message, an address or only the ID. */
export const findLinkId = (text: string): string | null => new RegExp(`(?<!\\w)${LINK_ID}(?!\\w)`).exec(text)?.[0] ?? null;

export const linkPath = (id: string, search: string) => `/pay/${id}${search}`;
export const shopPath = (id: string, search: string) => `/shop/${id}${search}`;
export const sessionPath = (id: string) => `/session/${id}`;
