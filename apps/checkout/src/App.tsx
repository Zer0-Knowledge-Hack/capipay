import { useEffect, useReducer, useRef, useState, useSyncExternalStore } from "react";
import markCrema from "../../../docs/brand/logo/capipay-mark-crema.svg";
import { createApi, type FailureReason } from "./api";
import { DICTS, initialLang, LANG_NAMES, LANGS, saveLang, searchWithLang, type Lang } from "./i18n";
import { LakePattern } from "./ornaments";
import { failureCopy, FailurePage, SessionPage } from "./pages";
import { watchSession, type Timers } from "./polling";
import { linkPath, parseRoute, sessionPath } from "./route";
import { viewOf, type PublicSession } from "./session";
import { afterFailure, type State } from "./state";

const api = createApi();
const timers: Timers = {
  set: (run, delay) => window.setTimeout(run, delay),
  clear: (id) => window.clearTimeout(id),
  now: api.now,
  random: Math.random,
};

/** The link the session was opened from. It is kept in the history entry, so it survives a reload. */
const linkOfThisSession = (): string | undefined => (history.state as { linkId?: string } | null)?.linkId;

/** Opens the link of the URL, or follows its session. `attempt` changes when the buyer tries again. */
function useCheckout(attempt: number): State {
  const [state, setState] = useState<State>({ kind: "loading" });
  useEffect(() => {
    let left = false;
    let stopWatching = () => {};
    setState({ kind: "loading" });

    const follow = (sessionId: string, first?: PublicSession) => {
      let session = first;
      const watcher = watchSession({
        load: () => api.getSession(sessionId),
        onSession: (next) => setState({ kind: "session", session: (session = next), offline: false }),
        onFailure: ({ reason }) => setState(afterFailure(session, reason)),
        timers,
      });
      const onVisible = () => document.visibilityState === "visible" && watcher.wake();
      document.addEventListener("visibilitychange", onVisible);
      stopWatching = () => {
        watcher.stop();
        document.removeEventListener("visibilitychange", onVisible);
      };
      watcher.start();
    };

    const route = parseRoute(location.pathname);
    if (route.kind === "unknown") setState({ kind: "failed", reason: "not_found", page: "link" });
    else if (route.kind === "incomplete") setState({ kind: "failed", reason: "link_incomplete", page: "link" });
    else if (route.kind === "session") follow(route.id);
    else {
      api.openLink(route.id).then(
        (session) => {
          if (left) return;
          // A reload must come back to this session instead of opening another one.
          history.replaceState({ linkId: route.id }, "", sessionPath(session.id) + location.search);
          setState({ kind: "session", session, offline: false });
          follow(session.id, session);
        },
        ({ reason }: { reason: FailureReason }) => !left && setState({ kind: "failed", reason, page: "link" }),
      );
    }
    return () => {
      left = true;
      stopWatching();
    };
  }, [attempt]);
  return state;
}

/** The current time. Read on every render, so an answer from the API is never compared with an older time. */
function useNow(): number {
  const [, tick] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, []);
  return api.now();
}

const onConnectionChange = (changed: () => void) => {
  addEventListener("online", changed);
  addEventListener("offline", changed);
  return () => {
    removeEventListener("online", changed);
    removeEventListener("offline", changed);
  };
};

export function App() {
  const [lang, setLang] = useState<Lang>(initialLang);
  const [attempt, setAttempt] = useState(0);
  const state = useCheckout(attempt);
  const now = useNow();
  const online = useSyncExternalStore(onConnectionChange, () => navigator.onLine);
  const t = DICTS[lang];
  const view = state.kind === "session" ? viewOf(state.session, now) : null;
  const failure = state.kind === "failed" ? failureCopy(t, { reason: state.reason, kind: state.page, online }) : null;
  const title = view ? t.views[view].label : (failure?.title ?? t.loading);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.title = `${title} · CapiPay`;
  }, [lang, title]);

  // What could not be opened without internet is opened once it is back.
  const waitsForInternet = useRef(false);
  const unavailable = state.kind === "failed" && state.reason === "unavailable";
  useEffect(() => {
    if (unavailable && online && waitsForInternet.current) setAttempt((count) => count + 1);
    waitsForInternet.current = unavailable && !online;
  }, [unavailable, online]);

  const linkId = linkOfThisSession();
  return (
    <div className={`page page--${view ?? state.kind}`}>
      <header>
        <LakePattern />
        <span className="lockup"><img src={markCrema} alt="" width="52" />CapiPay</span>
        <select
          aria-label={t.language}
          value={lang}
          onChange={(event) => {
            const next = event.target.value as Lang;
            setLang(next);
            saveLang(next);
            history.replaceState(history.state, "", location.pathname + searchWithLang(location.search, next));
          }}
        >
          {LANGS.map((code) => <option key={code} value={code}>{LANG_NAMES[code]}</option>)}
        </select>
      </header>
      <main>
        {state.kind === "loading" && <section className="card summary" role="status"><p>{t.loading}</p></section>}
        {state.kind === "failed" && <FailurePage t={t} reason={state.reason} kind={state.page} online={online} onRetry={() => setAttempt(attempt + 1)} />}
        {state.kind === "session" && (
          <SessionPage t={t} session={state.session} now={now} offline={state.offline} restartHref={linkId && linkPath(linkId, location.search)} />
        )}
      </main>
      <footer>{t.verifiedBy} <strong>CapiPay</strong></footer>
    </div>
  );
}
