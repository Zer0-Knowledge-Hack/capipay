import type { Role } from "./api";

export type Page = "home" | "charge" | "links" | "stores" | "team" | "account";

const PAGES: Record<Role, Page[]> = {
  owner: ["home", "charge", "links", "stores", "team", "account"],
  manager: ["charge", "links", "account"],
  cashier: ["charge", "account"],
};

export const pagesFor = (role: Role): Page[] => PAGES[role];

/** The page of a path, or the first one of the role when it has no such page. */
export function pageOf(path: string, role: Role): Page {
  const name = path === "/" ? "home" : path.slice(1);
  return PAGES[role].find((page) => page === name) ?? PAGES[role][0]!;
}

export function inviteToken({ pathname, hash }: { pathname: string; hash: string }): string | null {
  return pathname === "/join" && hash.length > 1 ? hash.slice(1) : null;
}
