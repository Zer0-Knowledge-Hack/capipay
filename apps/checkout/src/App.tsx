import { useEffect, useReducer, useState } from "react";
import markCrema from "../../../docs/brand/logo/capipay-mark-crema.svg";
import { createApi, type FailureReason } from "./api";
import { DICTS, initialLang, LANG_NAMES, LANGS, saveLang, searchWithLang, type Lang } from "./i18n";
import { LakePattern } from "./ornaments";
import { FailurePage, SessionPage } from "./pages";
import { watchSession, type Timers } from "./polling";
import { linkPath, parseRoute, sessionPath, shopPath, type Route } from "./route";
import { forgetCart, ShopPage } from "./shop";
import { viewOf, type PublicSession } from "./session";
import { afterFailure, type State } from "./state";
import { useExtensionPay } from "./use-extension-pay";

const api = createApi();
const timers: Timers = {
  set: (run, delay) => window.setTimeout(run, delay),
  clear: (id) => window.clearTimeout(id),
  now: api.now,
  random: Math.random,
};

/** The link or the shop the session was opened from. It is kept in the history entry, so it survives a reload. */
const originOfThisSession = () => (history.state ?? {}) as { linkId?: string; shopId?: string };

/** Opens the link of the route, or follows its session. A new route object, even an equal one, starts again. */
function useCheckout(route: Route): State {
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

    if (route.kind === "shop") return;
    if (route.kind === "unknown") setState({ kind: "failed", reason: "not_found", page: "link" });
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
  }, [route]);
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

export function App() {
  const [lang, setLang] = useState<Lang>(initialLang);
  const [route, setRoute] = useState<Route>(() => parseRoute(location.pathname));
  const [closed, setClosed] = useState<FailureReason | null>(null);
  const state = useCheckout(route);
  const now = useNow();
  const extension = useExtensionPay(state.kind === "session" ? state.session : null, api.now);
  const t = DICTS[lang];
  const view = state.kind === "session" ? viewOf(state.session, now) : null;
  const title = view ? t.views[view].label : route.kind === "shop" ? t.shop.title : t.loading;

  useEffect(() => {
    document.documentElement.lang = lang;
    document.title = `${title} · CapiPay`;
  }, [lang, title]);

  const restart = () => {
    setClosed(null);
    setRoute(parseRoute(location.pathname));
  };
  useEffect(() => {
    window.addEventListener("popstate", restart);
    return () => window.removeEventListener("popstate", restart);
  }, []);

  const { linkId, shopId } = originOfThisSession();
  const origin = linkId ? linkPath(linkId, location.search) : shopId && shopPath(shopId, location.search);
  useEffect(() => {
    if (view === "paid" && shopId) forgetCart(shopId);
  }, [view, shopId]);
  const openSession = (from: string, session: PublicSession) => {
    history.pushState({ shopId: from }, "", sessionPath(session.id) + location.search);
    scrollTo(0, 0);
    setRoute(parseRoute(location.pathname));
  };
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
        {route.kind === "shop" && (closed
          ? <FailurePage t={t} reason={closed} kind="shop" onRetry={restart} />
          : <ShopPage key={route.id} t={t} api={api} shopId={route.id} onSession={(session) => openSession(route.id, session)} onFailure={setClosed} />)}
        {route.kind !== "shop" && state.kind === "loading" && <section className="card summary" role="status"><p>{t.loading}</p></section>}
        {state.kind === "failed" && <FailurePage t={t} reason={state.reason} kind={state.page} onRetry={restart} />}
        {state.kind === "session" && (
          <SessionPage t={t} session={state.session} now={now} offline={state.offline} restartHref={origin} fromShop={shopId !== undefined} extension={extension} />
        )}
      </main>
      <footer>{t.verifiedBy} <strong>CapiPay</strong></footer>
    </div>
  );
}
