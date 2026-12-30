import { api, type Profile } from "./api";
import { dayOf, periodOf } from "./report";
import { queryOf, SaleRows } from "./reports";
import { firstName, Loaded, useLoad, useText } from "./ui";

export function Home({ profile, go }: { profile: Profile; go: (path: string) => void }) {
  const { t } = useText();
  const today = dayOf(new Date());
  const data = useLoad(async () => {
    const [account, stores, products, team, day, latest] = await Promise.all([
      api.account(),
      api.stores(),
      api.products(),
      api.team(),
      api.report(queryOf({ ...periodOf("today", today) })),
      api.sales(queryOf({ ...periodOf("month_30", today) })),
    ]);
    return { account, stores, products, team, day, latest: latest.data.slice(0, 5) };
  });
  return (
    <>
      <div>
        <p className="label">{profile.account.name}</p>
        <h1>{t.hello(firstName(profile.member.name))}</h1>
      </div>
      <Loaded of={data}>
        {({ account, stores, products, team, day, latest }) => {
          const steps = [
            { text: t.guideWallet, path: "/wallet", done: account.payout_address !== null },
            { text: t.guideStore, path: "/stores", done: stores.every((s) => s.country !== null) },
            { text: t.guideProduct, path: "/products", done: products.length > 0 },
            { text: t.guideShop, path: "/stores", done: stores.some((s) => s.shop_enabled) },
            { text: t.guidePin, path: "/account", done: profile.member.has_pin },
            { text: t.guideTeam, path: "/team", done: team.members.length + team.invitations.length > 1 },
          ];
          const done = steps.filter((s) => s.done).length;
          return (
            <>
              <div className="tiles">
                <section className="card tile">
                  <h2>{t.today}</h2>
                  <p className="figure">{day.totals.collected} USDC</p>
                  <p className="note">{t.salesOf(day.totals.sales)}</p>
                </section>
                <section className="card tile">
                  <h2>{t.month}</h2>
                  <p className="figure">{account.collected_this_month} USDC</p>
                </section>
              </div>
              {account.payout_address !== null && (
                <div className="actions actions--home">
                  <button type="button" className="button button--fit" onClick={() => go("/charge")}>
                    {t.chargeTitle}
                  </button>
                  <button type="button" className="button button--quiet button--fit" onClick={() => go("/links")}>
                    {t.tabs.links}
                  </button>
                </div>
              )}
              {done < steps.length && (
                <section className="card">
                  <div className="split">
                    <h2>{t.guideTitle}</h2>
                    <span className="note">{t.guideDone(done, steps.length)}</span>
                  </div>
                  <ol className="guide">
                    {steps
                      .filter((step) => !step.done)
                      .map((step) => (
                        <li key={step.text}>
                          <button type="button" onClick={() => go(step.path)}>
                            {step.text}
                          </button>
                        </li>
                      ))}
                  </ol>
                </section>
              )}
              {latest.length > 0 && (
                <section className="card">
                  <div className="split">
                    <h2>{t.latestSales}</h2>
                    <button type="button" className="text" onClick={() => go("/sales")}>
                      {t.seeAll}
                    </button>
                  </div>
                  <SaleRows sales={latest} />
                </section>
              )}
            </>
          );
        }}
      </Loaded>
    </>
  );
}
