import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import markCrema from "../../../docs/brand/logo/capipay-mark-crema.svg";
import { LakePattern } from "../../checkout/src/ornaments";
import { api, SIGNED_OUT, type Member, type Profile } from "./api";
import { JoinBrand } from "./brand";
import { Join, SignIn } from "./entry";
import { DICTS, errorText, initialLang, LANG_NAMES, LANGS, saveLang, type Lang } from "./i18n";
import { AccountPage, People, Stores, Wallet } from "./manage";
import { Home } from "./home";
import { Icon } from "./icons";
import { brandToken, chargeOf, inviteToken, pageOf, pathOf, sectionOf, sectionsFor, tabsOf, type Page } from "./route";
import { Products } from "./products";
import { Reports, Sales } from "./reports";
import { Charge, Links } from "./sell";
import { Text, useText } from "./ui";

type Session = { kind: "loading" } | { kind: "out" } | { kind: "failed"; code: string } | { kind: "in"; profile: Profile };

export function App() {
  const [lang, setLang] = useState<Lang>(initialLang);
  const [session, setSession] = useState<Session>({ kind: "loading" });
  const [path, setPath] = useState(location.pathname);
  const [token, setToken] = useState(() => inviteToken(location));
  const [brand, setBrand] = useState(() => brandToken(location));
  const t = DICTS[lang];

  const load = () => {
    setSession({ kind: "loading" });
    api.me().then(
      (profile) => setSession({ kind: "in", profile }),
      ({ code }: { code: string }) => setSession(code === "unauthorized" ? { kind: "out" } : { kind: "failed", code }),
    );
  };
  useEffect(load, []);
  useEffect(() => {
    // Removed by the owner, a new PIN on another device, or simply expired.
    const onOut = () => setSession((now) => (now.kind === "in" ? { kind: "out" } : now));
    window.addEventListener(SIGNED_OUT, onOut);
    return () => window.removeEventListener(SIGNED_OUT, onOut);
  }, []);
  useEffect(() => {
    // Also when only the part after the # changes, which is how a second invitation opens in the same tab.
    const onPop = () => {
      setPath(location.pathname);
      setToken(inviteToken(location));
      setBrand(brandToken(location));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  const signedIn = session.kind === "in" && token === null;
  useEffect(() => {
    // The tab of a shared device does not keep the name of the business.
    if (!signedIn) document.title = "CapiPay";
  }, [signedIn]);

  const go = (to: string) => {
    history.pushState(null, "", to);
    setPath(to);
    setBrand(null);
    window.scrollTo(0, 0);
  };
  const enter = (profile: Profile) => {
    setToken(null);
    if (location.pathname === "/join") go("/");
    setSession({ kind: "in", profile });
  };

  let body: ReactNode;
  // An invitation wins over the current session: a store's device may belong to somebody else.
  if (token !== null) body = <Join token={token} onEnter={enter} />;
  else if (session.kind === "loading")
    body = (
      <p className="note" role="status">
        {t.loading}
      </p>
    );
  else if (session.kind === "failed") {
    body = (
      <section className="card">
        <p>{errorText(t, session.code)}</p>
        <button type="button" className="button" onClick={load}>
          {t.retry}
        </button>
      </section>
    );
  } else if (session.kind === "out") body = <SignIn onEnter={enter} />;
  else {
    const { profile } = session;
    body = (
      <Signed
        profile={profile}
        page={pageOf(path, profile.member.role)}
        sale={chargeOf(path)}
        brand={brand}
        go={go}
        onLeave={() => (setSession({ kind: "out" }), go("/"))}
        onMember={(member) => setSession({ kind: "in", profile: { ...profile, member } })}
      />
    );
  }

  return (
    <Text.Provider value={{ t, lang }}>
      <div className="page">
        <header>
          <LakePattern />
          <span className="lockup">
            <img src={markCrema} alt="" width="44" />
            CapiPay
          </span>
          <select
            aria-label={t.language}
            value={lang}
            onChange={(event) => (setLang(event.target.value as Lang), saveLang(event.target.value as Lang))}
          >
            {LANGS.map((code) => (
              <option key={code} value={code}>
                {LANG_NAMES[code]}
              </option>
            ))}
          </select>
        </header>
        {body && (signedIn ? body : <main className="entry">{body}</main>)}
      </div>
    </Text.Provider>
  );
}

interface SignedProps {
  profile: Profile;
  page: Page;
  sale: string | null;
  /** The invitation of a brand, from its link. */
  brand: string | null;
  go: (path: string) => void;
  onLeave: () => void;
  onMember: (member: Member) => void;
}

function Signed({ profile, page, sale, brand, go, onLeave, onMember }: SignedProps) {
  const { t } = useText();
  const { member, account } = profile;
  const [store, setStore] = useState<string | null>(null);
  const follow = (path: string) => (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    go(path);
  };
  const tabs = tabsOf(sectionOf(page), member.role);
  // Somebody with a single page of settings goes straight to it.
  const nameOf = (section: ReturnType<typeof sectionOf>) => (section === "settings" && member.role !== "owner" ? t.tabs.account : t.nav[section]);
  const title = nameOf(sectionOf(page));
  useEffect(() => {
    document.title = `${tabs.length > 1 ? t.tabs[page as keyof typeof t.tabs] : title} · ${account.name}`;
  }, [page, t, account.name]);
  const joining = member.role === "owner" ? brand : null;
  return (
    <div className="signed">
      <nav aria-label={t.menu}>
        {sectionsFor(member.role).map((section) => {
          const path = pathOf(tabsOf(section, member.role)[0]!);
          return (
            <a key={section} href={path} onClick={follow(path)} aria-current={section === sectionOf(page) ? "page" : undefined}>
              <Icon of={section} />
              {nameOf(section)}
            </a>
          );
        })}
      </nav>
      {joining !== null && (
        <main>
          <JoinBrand key={joining} token={joining} onDone={() => go("/stores")} />
        </main>
      )}
      <main hidden={joining !== null} className={["home", "sales", "reports", "products"].includes(page) ? "wide" : undefined}>
        {page !== "home" && (
          <div className="top">
            <h1>{title}</h1>
            {tabs.length > 1 && (
              <div className="subnav">
                {tabs.map((tab) => (
                  <a key={tab} href={pathOf(tab)} onClick={follow(pathOf(tab))} aria-current={tab === page ? "page" : undefined}>
                    {t.tabs[tab as keyof typeof t.tabs]}
                  </a>
                ))}
              </div>
            )}
          </div>
        )}
        {page === "home" && <Home profile={profile} go={go} />}
        {page === "charge" && <Charge key={sale} sale={sale} go={go} lastStore={store} onStore={setStore} />}
        {page === "links" && <Links />}
        {page === "sales" && <Sales role={member.role} />}
        {page === "reports" && <Reports role={member.role} />}
        {page === "products" && <Products role={member.role} />}
        {page === "stores" && <Stores />}
        {page === "team" && <People />}
        {page === "wallet" && <Wallet />}
        {page === "account" && <AccountPage member={member} onMember={onMember} onLeave={onLeave} />}
      </main>
    </div>
  );
}
