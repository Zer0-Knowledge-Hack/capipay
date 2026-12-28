import type { ApiFailure, FailureReason } from "./api";
import type { PublicSession } from "./session";

export type State =
  | { kind: "loading" }
  | { kind: "failed"; reason: FailureReason; page: "link" | "session" }
  | { kind: "session"; session: PublicSession; offline: boolean };

/** What to show when asking for a session fails. An open one stays while the page tries again, which it does unless the session no longer exists. */
export function afterFailure(session: PublicSession | undefined, reason: FailureReason): State {
  if (session && reason !== "not_found") return { kind: "session", session, offline: true };
  return { kind: "failed", reason, page: "session" };
}

/** What replaces `shown` after a failure. A payment that left the screen comes back only with a good answer. */
export function onFailure(shown: State, { reason, disagrees }: ApiFailure): State {
  return afterFailure(shown.kind === "session" && !disagrees ? shown.session : undefined, reason);
}
