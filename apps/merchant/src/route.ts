import type { Role } from "./api";

export type Page = "home" | "reports" | "sales" | "charge" | "products" | "links" | "stores" | "team" | "account";

const PAGES: Record<Role, Page[]> = {
  owner: ["home", "charge", "sales", "reports", "products", "links", "stores", "team", "account"],
  manager: ["charge", "sales", "reports", "products", "links", "account"],
  cashier: ["charge", "sales", "account"],
};

export const pagesFor = (role: Role): Page[] => PAGES[role];

/** The page of a path, or the first one of the role when it has no such page. */
export function pageOf(path: string, role: Role): Page {
  const name = path === "/" ? "home" : path.split("/")[1];
  return PAGES[role].find((page) => page === name) ?? PAGES[role][0]!;
}

/** `/charge/cs_...` is a sale in progress: a reload or another page never loses it. */
export const chargeOf = (path: string): string | null => /^\/charge\/(cs_[a-z2-7]+)$/.exec(path)?.[1] ?? null;

/** The token after the # of a link, which never reaches a server log. */
const tokenOf = (path: string) => ({ pathname, hash }: { pathname: string; hash: string }): string | null =>
  pathname === path && hash.length > 1 ? hash.slice(1) : null;
export const inviteToken = tokenOf("/join");
export const brandToken = tokenOf("/brand");
