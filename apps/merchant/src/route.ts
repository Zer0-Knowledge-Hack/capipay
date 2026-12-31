import type { Role } from "./api";

export type Page = "home" | "charge" | "links" | "sales" | "reports" | "products" | "stores" | "team" | "wallet" | "account";
export type Section = "home" | "charge" | "sales" | "products" | "settings";

/** The menu. Pages that are used together share a section, and are its tabs. */
const SECTIONS: Record<Section, Page[]> = {
  home: ["home"],
  charge: ["charge", "links"],
  sales: ["sales", "reports"],
  products: ["products"],
  settings: ["stores", "team", "wallet", "account"],
};

/** The first page of a role is the one it lands on. */
const PAGES: Record<Role, Page[]> = {
  owner: ["home", "charge", "links", "sales", "reports", "products", "stores", "team", "wallet", "account"],
  manager: ["charge", "links", "sales", "reports", "products", "account"],
  cashier: ["charge", "sales", "account"],
};

export const tabsOf = (section: Section, role: Role): Page[] => SECTIONS[section].filter((page) => PAGES[role].includes(page));
export const sectionsFor = (role: Role): Section[] => (Object.keys(SECTIONS) as Section[]).filter((section) => tabsOf(section, role).length > 0);
export const sectionOf = (page: Page): Section => sectionsFor("owner").find((section) => SECTIONS[section].includes(page))!;
export const pathOf = (page: Page): string => (page === "home" ? "/" : `/${page}`);

/** The page of a path, or the first one of the role when it has no such page. */
export function pageOf(path: string, role: Role): Page {
  const name = path === "/" ? "home" : path.split("/")[1];
  return PAGES[role].find((page) => page === name) ?? PAGES[role][0]!;
}

/** `/charge/cs_...` is a sale in progress: a reload or another page never loses it. */
export const chargeOf = (path: string): string | null => /^\/charge\/(cs_[a-z2-7]+)$/.exec(path)?.[1] ?? null;

/** The token after the # of a link, which never reaches a server log. */
const tokenOf =
  (path: string) =>
  ({ pathname, hash }: { pathname: string; hash: string }): string | null =>
    pathname === path && hash.length > 1 ? hash.slice(1) : null;
export const inviteToken = tokenOf("/join");
export const brandToken = tokenOf("/brand");
