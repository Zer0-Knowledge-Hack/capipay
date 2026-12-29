import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import markCrema from "../../../docs/brand/logo/capipay-mark-crema.svg";
import { LakePattern } from "../../checkout/src/ornaments";
import { api, SIGNED_OUT, type Member, type Profile } from "./api";
import { JoinBrand } from "./brand";
import { Join, SignIn } from "./entry";
import { DICTS, errorText, initialLang, LANG_NAMES, LANGS, saveLang, type Lang } from "./i18n";
import { AccountPage, People, Stores } from "./manage";
import { brandToken, chargeOf, inviteToken, pageOf, pagesFor, type Page } from "./route";
import { Products } from "./products";
import { Reports, Sales } from "./reports";
import { Charge, Links } from "./sell";
import { firstName, Loaded, Text, useLoad, useText } from "./ui";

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
  else if (session.kind === "loading") body = <p className="note" role="status">{t.loading}</p>;
  else if (session.kind === "failed") {
    body = <section className="card"><p>{errorText(t, session.code)}</p><button type="button" className="button" onClick={load}>{t.retry}</button></section>;
  } else if (session.kind === "out") body = <SignIn onEnter={enter} />;
  else {
    const { profile } = session;
    body = (
      <Signed
        profile={profile} page={pageOf(path, profile.member.role)} sale={chargeOf(path)} brand={brand} go={go} onLeave={() => (setSession({ kind: "out" }), go("/"))}
        onMember={(member) => setSession({ kind: "in", profile: { ...profile, member } })}
      />
    );
  }

  return (
    <Text.Provider value={{ t, lang }}>
      <div className="page">
        <header>
          <LakePattern />
          <span className="lockup"><img src={markCrema} alt="" width="44" />CapiPay</span>
          <select aria-label={t.language} value={lang} onChange={(event) => (setLang(event.target.value as Lang), saveLang(event.target.value as Lang))}>
            {LANGS.map((code) => <option key={code} value={code}>{LANG_NAMES[code]}</option>)}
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
  useEffect(() => {
    document.title = `${t.nav[page]} · ${account.name}`;
  }, [page, t, account.name]);
  const joining = member.role === "owner" ? brand : null;
  return (
    <>
      <nav>
        {pagesFor(member.role).map((p) => {
          const path = p === "home" ? "/" : `/${p}`;
          return <a key={p} href={path} onClick={follow(path)} aria-current={p === page ? "page" : undefined}>{t.nav[p]}</a>;
        })}
      </nav>
      {joining !== null && <main><JoinBrand key={joining} token={joining} onDone={() => go("/stores")} /></main>}
      <main hidden={joining !== null}>
        {page === "home" && <Home profile={profile} go={go} />}
        {page === "charge" && <Charge key={sale} sale={sale} go={go} lastStore={store} onStore={setStore} />}
        {page === "products" && <Products role={member.role} />}
        {page === "sales" && <Sales role={member.role} />}
        {page === "reports" && <Reports role={member.role} />}
        {page === "links" && <Links />}
        {page === "stores" && <Stores />}
        {page === "team" && <People />}
        {page === "account" && <AccountPage member={member} onMember={onMember} onLeave={onLeave} />}
      </main>
    </>
  );
}

function Home({ profile, go }: { profile: Profile; go: (path: string) => void }) {
  const { t } = useText();
  const data = useLoad(async () => {
    const [account, stores, products, team] = await Promise.all([api.account(), api.stores(), api.products(), api.team()]);
    return { account, stores, products, team };
  });
  return (
    <>
      <div><p className="label">{profile.account.name}</p><h1>{t.hello(firstName(profile.member.name))}</h1></div>
      <Loaded of={data}>
        {({ account, stores, products, team }) => {
          const steps = [
            { text: t.guideWallet, path: "/account", done: account.payout_address !== null },
            { text: t.guideStore, path: "/stores", done: stores.every((s) => s.country !== null) },
            { text: t.guideProduct, path: "/products", done: products.length > 0 },
            { text: t.guideShop, path: "/stores", done: stores.some((s) => s.shop_enabled) },
            { text: t.guidePin, path: "/account", done: profile.member.has_pin },
            { text: t.guideTeam, path: "/team", done: team.members.length + team.invitations.length > 1 },
          ];
          const done = steps.filter((s) => s.done).length;
          return (
            <>
              {done < steps.length && (
                <section className="card">
                  <div className="split"><h2>{t.guideTitle}</h2><span className="note">{t.guideDone(done, steps.length)}</span></div>
                  <ol className="guide">
                    {steps.map((step) => (
                      <li key={step.text} className={step.done ? "done" : undefined}>
                        {step.done ? <span>{step.text}</span> : <button type="button" onClick={() => go(step.path)}>{step.text}</button>}
                      </li>
                    ))}
                  </ol>
                </section>
              )}
              <section className="card">
                <h2>{t.month}</h2>
                <p className="data amount">{account.collected_this_month} USDC</p>
                <div className="actions"><button type="button" className="small" onClick={() => go("/reports")}>{t.seeReports}</button></div>
              </section>
            </>
          );
        }}
      </Loaded>
    </>
  );
}
