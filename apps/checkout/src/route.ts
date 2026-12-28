export type Route = { kind: "link"; id: string } | { kind: "session"; id: string } | { kind: "shop"; id: string } | { kind: "unknown" };

/** `/pay/plink_...` and `/shop/store_...` are what a merchant shares. `/session/cs_...` is one attempt to pay. */
export function parseRoute(pathname: string): Route {
  const link = /^\/pay\/(plink_[a-z2-7]+)\/?$/.exec(pathname);
  if (link) return { kind: "link", id: link[1]! };
  const session = /^\/session\/(cs_[a-z2-7]+)\/?$/.exec(pathname);
  if (session) return { kind: "session", id: session[1]! };
  const shop = /^\/shop\/(store_[a-z2-7]+)\/?$/.exec(pathname);
  if (shop) return { kind: "shop", id: shop[1]! };
  return { kind: "unknown" };
}

export const linkPath = (id: string, search: string) => `/pay/${id}${search}`;
export const shopPath = (id: string, search: string) => `/shop/${id}${search}`;
export const sessionPath = (id: string) => `/session/${id}`;
