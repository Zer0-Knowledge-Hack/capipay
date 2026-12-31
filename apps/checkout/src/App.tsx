import { useEffect, useReducer, useRef, useState, useSyncExternalStore } from "react";
import markCrema from "../../../docs/brand/logo/capipay-mark-crema.svg";
import { createApi, type FailureReason } from "./api";
import { DICTS, initialLang, LANG_NAMES, LANGS, saveLang, searchWithLang, type Lang } from "./i18n";
import { LakePattern } from "./ornaments";
import { failureCopy, FailurePage, SessionPage } from "./pages";
import { watchSession, type Timers } from "./polling";
import { linkPath, parseRoute, sessionPath, shopPath, type Route } from "./route";
import { forgetCart, ShopPage } from "./shop";
import type { Shop } from "./cart";
import { viewOf, type PublicSession } from "./session";
import { afterFailure, type State } from "./state";
import { useExtensionPay } from "./use-extension-pay";

const HOME = "https://capipay.pages.dev";
const api = createApi();
const timers: Timers = {
  set: (run, delay) => window.setTimeout(run, delay),
  clear: (id) => window.clearTimeout(id),
  now: api.now,
  random: Math.random,
};

/** The link or the shop the session was opened from. It is kept in the history entry, so it survives a reload. */
const originOfThisSession = () => (history.state ?? {}) as { linkId?: string; shopId?: string; shopName?: string };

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
        onSession: (next) => {
          session = next;
          setState({ kind: "session", session, offline: false });
        },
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
  const [route, setRoute] = useState<Route>(() => parseRoute(location.pathname));
  const [closed, setClosed] = useState<FailureReason | null>(null);
  const [shop, setShop] = useState<Shop["store"] | null>(null);
  const state = useCheckout(route);
  const now = useNow();
  const extension = useExtensionPay(state.kind === "session" ? state.session : null, api.now);
  const online = useSyncExternalStore(onConnectionChange, () => navigator.onLine);
  const t = DICTS[lang];
  const view = state.kind === "session" ? viewOf(state.session, now) : null;
  const failure = state.kind === "failed" ? failureCopy(t, { reason: state.reason, kind: state.page, online }) : null;
  const title = view ? t.views[view].label : (failure?.title ?? (route.kind === "shop" ? t.shop.title : t.loading));
  // A shop is the place of its merchant: CapiPay only takes the payment.
  const inShop = route.kind === "shop" && closed === null;

  useEffect(() => {
    document.documentElement.lang = lang;
    document.title = inShop && shop ? shop.name : `${title} · CapiPay`;
  }, [lang, title, inShop, shop]);

  const restart = () => {
    setClosed(null);
    setRoute(parseRoute(location.pathname));
  };
  useEffect(() => {
    window.addEventListener("popstate", restart);
    return () => window.removeEventListener("popstate", restart);
  }, []);

  const { linkId, shopId, shopName } = originOfThisSession();
  const origin = linkId ? linkPath(linkId, location.search) : shopId && shopPath(shopId, location.search);
  useEffect(() => {
    if (view === "paid" && shopId) forgetCart(shopId);
  }, [view, shopId]);
  const openSession = (from: string, session: PublicSession) => {
    history.pushState({ shopId: from, shopName: shop?.name }, "", sessionPath(session.id) + location.search);
    scrollTo(0, 0);
    setRoute(parseRoute(location.pathname));
  };

  // What could not be opened without internet is opened once it is back.
  const waitsForInternet = useRef(false);
  const unavailable = closed === "unavailable" || (state.kind === "failed" && state.reason === "unavailable");
  useEffect(() => {
    if (unavailable && online && waitsForInternet.current) restart();
    waitsForInternet.current = unavailable && !online;
  }, [unavailable, online]);

  return (
    <div className={`page page--${inShop ? "shop" : (view ?? state.kind)}`}>
      <header>
        {!inShop && (
          <>
            <LakePattern />
            <span className="lockup">
              <img src={markCrema} alt="" width="52" />
              CapiPay
            </span>
          </>
        )}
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
          {LANGS.map((code) => (
            <option key={code} value={code}>
              {LANG_NAMES[code]}
            </option>
          ))}
        </select>
      </header>
      <main>
        {route.kind === "shop" &&
          (closed ? (
            <FailurePage t={t} reason={closed} kind="shop" online={online} onRetry={restart} />
          ) : (
            <ShopPage
              key={route.id}
              t={t}
              api={api}
              shopId={route.id}
              lang={lang}
              onOpen={setShop}
              onSession={(session) => openSession(route.id, session)}
              onFailure={setClosed}
            />
          ))}
        {route.kind !== "shop" && state.kind === "loading" && (
          <section className="card summary" role="status">
            <p>{t.loading}</p>
          </section>
        )}
        {state.kind === "failed" && <FailurePage t={t} reason={state.reason} kind={state.page} online={online} onRetry={restart} />}
        {state.kind === "session" && (
          <SessionPage
            t={t}
            session={state.session}
            now={now}
            offline={state.offline}
            restartHref={origin}
            fromShop={shopId !== undefined}
            seller={shopName}
            extension={extension}
          />
        )}
      </main>
      <footer>
        {t.verifiedBy} <a href={HOME}>CapiPay</a>
      </footer>
    </div>
  );
}
