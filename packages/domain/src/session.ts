import { DomainError } from "./errors";

export const SESSION_STATUSES = [
  "created",
  "pending",
  "partially_paid",
  "paid",
  "expired",
  "late_payment",
  "partially_refunded",
  "refunded",
] as const;

export type SessionStatus = (typeof SESSION_STATUSES)[number];

/**
 * The only allowed status changes (docs/product-definition.md, section 4).
 * `created`: the session exists. `pending`: its payment instructions were served.
 * Refund transitions are reachable from week 2 on.
 */
const TRANSITIONS: Readonly<Record<SessionStatus, readonly SessionStatus[]>> = {
  created: ["pending", "expired"],
  pending: ["paid", "partially_paid", "expired"],
  partially_paid: ["paid", "expired"],
  expired: ["late_payment"],
  late_payment: ["paid"],
  paid: ["refunded", "partially_refunded"],
  partially_refunded: ["refunded"],
  refunded: [],
};

export function canTransition(from: SessionStatus, to: SessionStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: SessionStatus, to: SessionStatus): void {
  if (!canTransition(from, to)) throw new DomainError("invalid_transition", `A session cannot go from ${from} to ${to}`);
}

/** Open sessions still wait for their amount and can expire. */
export function isOpen(status: SessionStatus): boolean {
  return status === "created" || status === "pending" || status === "partially_paid";
}

export const DEFAULT_SESSION_TTL_SECONDS = 10 * 60;
export const MIN_SESSION_TTL_SECONDS = 5 * 60;
export const MAX_SESSION_TTL_SECONDS = 24 * 60 * 60;

/** Returns the TTL in seconds, the default when none is given. */
export function validateSessionTtl(seconds: number | undefined): number {
  if (seconds === undefined) return DEFAULT_SESSION_TTL_SECONDS;
  if (!Number.isInteger(seconds) || seconds < MIN_SESSION_TTL_SECONDS || seconds > MAX_SESSION_TTL_SECONDS) {
    throw new DomainError(
      "invalid_session_ttl",
      `Session TTL must be a whole number of seconds from ${MIN_SESSION_TTL_SECONDS} to ${MAX_SESSION_TTL_SECONDS}`,
    );
  }
  return seconds;
}

/**
 * The one definition of the expiry boundary, shared by reconciliation and the expiry sweep:
 * a session is expired from its `expiresAt` instant on. The sweep should pass the close time of
 * the newest ledger it has processed, not wall-clock time, so a payment the watcher has not read
 * yet is never treated as late.
 */
export function isExpiredAt(expiry: Date, at: Date): boolean {
  return at.getTime() >= expiry.getTime();
}

export function expiresAt(createdAt: Date, ttlSeconds: number): Date {
  return new Date(createdAt.getTime() + ttlSeconds * 1000);
}
