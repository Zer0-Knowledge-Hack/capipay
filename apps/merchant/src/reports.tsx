import { useEffect, useState } from "react";
import { api, type Group, type Report, type Role, type Sale, type SaleRow } from "./api";
import { axisTop, bucketsOf, changeOf, dayOf, periodOf, PRESETS, timelineOf, type Bucket, type Moment, type Period, type Preset } from "./report";
import { Failure, Field, Loaded, useAction, useLoad, useText } from "./ui";

const EXPLORER = "https://stellar.expert/explorer/testnet/tx";
const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const STATUSES: Sale["status"][] = ["paid", "pending", "partially_paid", "expired", "late_payment", "refunded", "partially_refunded"];

export const queryOf = (values: Record<string, string>) =>
  new URLSearchParams(Object.entries({ ...values, tz: TIME_ZONE }).filter(([, value]) => value !== "")).toString();
const country = (code: string, lang: string) => new Intl.DisplayNames(lang, { type: "region" }).of(code) ?? code;

function usePeriod(first: Exclude<Preset, "custom">) {
  const today = dayOf(new Date());
  const [preset, setPreset] = useState<Preset>(first);
  const [custom, setCustom] = useState<Period>(periodOf(first, today));
  const period = preset === "custom" ? custom : periodOf(preset, today);
  const choose = (next: Preset) => {
    // The dates start from the ones on the screen.
    if (next === "custom") setCustom(period);
    setPreset(next);
  };
  return { preset, period, choose, setCustom };
}

function PeriodFilter({ preset, period, choose, setCustom }: ReturnType<typeof usePeriod>) {
  const { t } = useText();
  // A date that leaves the period backwards moves the other one with it.
  const from = (day: string) => setCustom({ from: day, to: day > period.to ? day : period.to });
  const to = (day: string) => setCustom({ from: day < period.from ? day : period.from, to: day });
  return (
    <>
      <Choice label={t.period} value={preset} onChange={(value) => choose(value as Preset)} options={PRESETS.map((p) => [p, t.periods[p]])} />
      {preset === "custom" && (
        <>
          <DateField label={t.from} value={period.from} onChange={from} />
          <DateField label={t.to} value={period.to} onChange={to} />
        </>
      )}
    </>
  );
}

/**
 * While a year is typed the field passes through dates such as year 2: they stay here until they make sense.
 * Leaving the field brings back the date in use. */
function DateField({ label, value, onChange }: { label: string; value: string; onChange: (day: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const type = (day: string) => {
    setText(day);
    if (day >= "2020-01-01" && day < "2100") onChange(day);
  };
  return <Field label={label} type="date" min="2020-01-01" max="2099-12-31" value={text} onChange={type} onBlur={() => setText(value)} />;
}

function Choice({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: [string, string][];
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}

export function Reports({ role }: { role: Role }) {
  const { t, lang } = useText();
  const period = usePeriod("week");
  const [filter, setFilter] = useState({ scope: "account", store_id: "", country: "", member_id: "" });
  const change = (next: Partial<typeof filter>) => setFilter({ ...filter, ...next });
  const options = useLoad(async () => {
    const owner = role === "owner";
    const [stores, team, brand] = await Promise.all([api.stores(), owner ? api.team() : null, owner ? api.brand() : null]);
    return { stores, members: team?.members ?? [], franchises: brand?.franchises.length ?? 0 };
  });
  const query = queryOf({ ...period.period, ...filter });
  const report = useLoad(() => api.report(query), query);
  const { stores, members, franchises } = options.data ?? { stores: [], members: [], franchises: 0 };
  const countries = [...new Set(stores.flatMap((s) => s.country ?? []))];
  const brand = filter.scope === "brand";
  return (
    <>
      <div className="filters">
        <PeriodFilter {...period} />
        {franchises > 0 && (
          <Choice
            label={t.scope}
            value={filter.scope}
            options={[
              ["account", t.scopeMine],
              ["brand", t.scopeBrand],
            ]}
            onChange={(scope) => setFilter({ scope, store_id: "", country: "", member_id: "" })}
          />
        )}
        {!brand && stores.length > 1 && (
          <Choice
            label={t.store}
            value={filter.store_id}
            onChange={(store_id) => change({ store_id })}
            options={[["", t.allOfThem], ...stores.map((s): [string, string] => [s.id, s.name])]}
          />
        )}
        {!brand && countries.length > 1 && (
          <Choice
            label={t.country}
            value={filter.country}
            onChange={(code) => change({ country: code })}
            options={[["", t.all], ...countries.map((c): [string, string] => [c, country(c, lang)])]}
          />
        )}
        {!brand && members.length > 1 && (
          <Choice
            label={t.person}
            value={filter.member_id}
            onChange={(member_id) => change({ member_id })}
            options={[["", t.allOfThem], ...members.map((m): [string, string] => [m.id, m.name])]}
          />
        )}
      </div>
      {options.failure && (
        <div className="split">
          <Failure code={options.failure} />
          <button type="button" className="small" onClick={() => void options.reload()}>
            {t.retry}
          </button>
        </div>
      )}
      <Loaded of={report}>{(data) => <Results report={data} brand={brand} loading={report.stale} />}</Loaded>
    </>
  );
}

function Results({ report, brand, loading }: { report: Report; brand: boolean; loading: boolean }) {
  const { t, lang } = useText();
  const { totals, previous_totals: before } = report;
  const named = (groups: Group[], missing: string) => groups.map((g) => ({ ...g, name: g.name ?? missing }));
  return (
    <div className="stack" aria-busy={loading}>
      <div className="tiles">
        <Tile name={t.collected} value={`${totals.collected} USDC`} change={changeOf(totals.collected, before.collected)} />
        <Tile name={brand ? t.netOfAll : t.net} value={`${totals.net} USDC`} change={changeOf(totals.net, before.net)} />
        <Tile name={t.salesCount} value={String(totals.sales)} change={changeOf(totals.sales, before.sales)} />
        <Tile name={t.average} value={`${totals.average} USDC`} change={changeOf(totals.average, before.average)} />
      </div>
      {totals.sales === 0 ? (
        <p className="card">{t.noSales}</p>
      ) : (
        <>
          <Columns buckets={bucketsOf(report.by_day)} />
          <div className="grid">
            <Ranking title={t.byBusiness} rows={named(report.by_business, "")} />
            <Ranking title={t.byStore} rows={named(report.by_store, "")} />
            <Ranking title={t.byCountry} rows={report.by_country.map((g) => ({ ...g, name: g.id === null ? t.noCountry : country(g.id, lang) }))} />
            <Ranking title={t.byPerson} rows={named(report.by_member, t.online)} />
            <Ranking
              title={t.topProducts}
              least={1}
              rows={report.top_products.map((p) => ({ ...p, sales: null, name: `${p.quantity} × ${p.name}` }))}
            />
          </div>
        </>
      )}
    </div>
  );
}

function Tile({ name, value, change }: { name: string; value: string; change: number | null }) {
  const { t } = useText();
  return (
    <section className="card tile">
      <h2>{name}</h2>
      <p className="figure">{value}</p>
      <p className="note">
        {change === null ? (
          t.noComparison
        ) : (
          <>
            <strong>
              {change > 0 ? "▲" : change < 0 ? "▼" : "="} {Math.abs(change)}%
            </strong>{" "}
            {t.versus}
          </>
        )}
      </p>
    </section>
  );
}

function useDays() {
  const { lang } = useText();
  const day = new Intl.DateTimeFormat(lang, { day: "numeric", month: "short", timeZone: "UTC" });
  return ({ from, to }: Pick<Bucket, "from" | "to">) => (from === to ? day.format(new Date(from)) : day.formatRange(new Date(from), new Date(to)));
}

function Columns({ buckets }: { buckets: Bucket[] }) {
  const { t, lang } = useText();
  const nameOf = useDays();
  const [chosen, setChosen] = useState<number | null>(null);
  const best = buckets.reduce((top, b, i) => (b.collected > buckets[top]!.collected ? i : top), 0);
  // The best one until somebody points at another.
  const shown = buckets[chosen ?? best] ?? buckets[best]!;
  const top = axisTop(buckets[best]!.collected);
  // Amounts use a point in every language, like the other amounts of the app. Only "10 mil" depends on the language.
  const tick = (value: number) =>
    top >= 10_000
      ? value.toLocaleString(lang, { notation: "compact", maximumFractionDigits: 7 })
      : value.toLocaleString("en", { useGrouping: false, maximumFractionDigits: 7 });
  const ends = [...new Set([0, Math.floor((buckets.length - 1) / 2), buckets.length - 1])];
  return (
    <section className="card">
      <div className="split">
        <h2>{t.overTime}</h2>
        <p className="note">
          <strong className="data">{shown.collected.toFixed(2)} USDC</strong> · {nameOf(shown)} · {t.salesOf(shown.sales)}
        </p>
      </div>
      <div className="chart" onPointerLeave={() => setChosen(null)}>
        <div className="axis" aria-hidden="true">
          <span>{tick(top)}</span>
          <span>{tick(top / 2)}</span>
          <span>0</span>
        </div>
        <div className="plot">
          {buckets.map((b, i) => (
            <button
              key={b.from}
              type="button"
              aria-label={`${nameOf(b)}: ${b.collected.toFixed(2)} USDC, ${t.salesOf(b.sales)}`}
              aria-pressed={i === (chosen ?? best)}
              onPointerEnter={() => setChosen(i)}
              onFocus={() => setChosen(i)}
              onClick={() => setChosen(i)}
            >
              <span style={{ height: `${(b.collected / top) * 100}%` }} />
            </button>
          ))}
        </div>
        <div className="days" aria-hidden="true">
          {ends.map((i) => (
            <span key={i}>{nameOf(buckets[i]!)}</span>
          ))}
        </div>
      </div>
      <details>
        <summary>{t.asTable}</summary>
        <table>
          <thead>
            <tr>
              <th scope="col">{t.period}</th>
              <th scope="col">USDC</th>
              <th scope="col">{t.salesCount}</th>
            </tr>
          </thead>
          <tbody>
            {buckets.map((b) => (
              <tr key={b.from}>
                <th scope="row">{nameOf(b)}</th>
                <td>{b.collected.toFixed(2)}</td>
                <td>{b.sales}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}

function Ranking({
  title,
  rows,
  least = 2,
}: {
  title: string;
  rows: { id: string | null; name: string; collected: string; sales: number | null }[];
  least?: number;
}) {
  const { t } = useText();
  // One single row says the same as the total.
  if (rows.length < least) return null;
  const top = Math.max(...rows.map((r) => Number(r.collected)));
  return (
    <section className="card">
      <h2>{title}</h2>
      <ol className="ranking">
        {rows.map((r) => (
          <li key={r.id ?? "none"}>
            <span>
              {r.name}
              {r.sales !== null && <small> · {t.salesOf(r.sales)}</small>}
            </span>
            <span className="data">{r.collected}</span>
            <span className="bar" style={{ width: `${(Number(r.collected) / top) * 100}%` }} />
          </li>
        ))}
      </ol>
    </section>
  );
}

export function Sales({ role }: { role: Role }) {
  const { t } = useText();
  const period = usePeriod("month_30");
  const [store, setStore] = useState("");
  const [status, setStatus] = useState("");
  const stores = useLoad(api.stores);
  const { busy, failure, run } = useAction();
  const download = () =>
    run(async () => {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await api.exportSales(query));
      link.download = `capipay-${period.period.from}-${period.period.to}.csv`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    });
  const query = queryOf({ ...period.period, store_id: store, status });
  return (
    <>
      <div className="filters">
        <PeriodFilter {...period} />
        {(stores.data?.length ?? 0) > 1 && (
          <Choice
            label={t.store}
            value={store}
            onChange={setStore}
            options={[["", t.allOfThem], ...stores.data!.map((s): [string, string] => [s.id, s.name])]}
          />
        )}
        <Choice
          label={t.status}
          value={status}
          onChange={setStatus}
          options={[["", t.all], ...STATUSES.map((s): [string, string] => [s, t.statuses[s]])]}
        />
      </div>
      {role !== "cashier" && (
        <div className="actions">
          <button type="button" className="small" disabled={busy} onClick={() => void download()}>
            {t.download}
          </button>
        </div>
      )}
      <Failure code={failure} />
      <SaleList key={query} query={query} />
    </>
  );
}

function SaleList({ query }: { query: string }) {
  const { t } = useText();
  const first = useLoad(() => api.sales(query));
  const [more, setMore] = useState<{ data: SaleRow[]; next_cursor: string | null } | null>(null);
  const { busy, failure, run } = useAction();
  return (
    <Loaded of={first}>
      {(page) => {
        const cursor = (more ?? page).next_cursor;
        const load = () =>
          run(async () => {
            const next = await api.sales(`${query}&cursor=${cursor}`);
            setMore({ data: [...(more?.data ?? []), ...next.data], next_cursor: next.next_cursor });
          });
        return (
          <>
            {page.data.length === 0 && <p className="card">{t.noSales}</p>}
            {page.data.length > 0 && (
              <section className="card">
                <SaleRows sales={[...page.data, ...(more?.data ?? [])]} />
              </section>
            )}
            <Failure code={failure} />
            {cursor !== null && (
              <button type="button" className="button button--quiet" disabled={busy} onClick={() => void load()}>
                {t.more}
              </button>
            )}
          </>
        );
      }}
    </Loaded>
  );
}

function useTime() {
  const { lang } = useText();
  const time = new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" });
  return (iso: string) => time.format(new Date(iso));
}

/** One line per sale, under the day it was made. A line opens the story of its sale. */
export function SaleRows({ sales }: { sales: SaleRow[] }) {
  const { lang } = useText();
  const day = new Intl.DateTimeFormat(lang, { weekday: "long", day: "numeric", month: "long" });
  const days = [...new Set(sales.map((sale) => dayOf(new Date(sale.created_at))))];
  return (
    <>
      {days.map((date) => {
        const those = sales.filter((sale) => dayOf(new Date(sale.created_at)) === date);
        return (
          <div key={date} className="day">
            <h3 className="label">{day.format(new Date(those[0]!.created_at))}</h3>
            <div className="rows">
              {those.map((sale) => (
                <SaleLine key={sale.id} sale={sale} />
              ))}
            </div>
          </div>
        );
      })}
    </>
  );
}

function SaleLine({ sale }: { sale: SaleRow }) {
  const { t, lang } = useText();
  const [open, setOpen] = useState(false);
  const hour = new Intl.DateTimeFormat(lang, { timeStyle: "short" }).format(new Date(sale.created_at));
  const what = sale.items?.map((i) => `${i.quantity} × ${[i.name, i.variant_name].filter(Boolean).join(" ")}`).join(", ") ?? t.anAmount;
  return (
    <div className="line">
      <button type="button" className="sale" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="what">
          <strong>{what}</strong>
          <small>{[hour, sale.store_name, sale.member_name ?? t.online].join(" · ")}</small>
        </span>
        <span className="money">
          <strong className="data">{sale.amount} USDC</strong>
          <span className={`status status--${sale.status}`}>{t.statuses[sale.status]}</span>
        </span>
      </button>
      {open && <Story id={sale.id} />}
    </div>
  );
}

function Story({ id }: { id: string }) {
  const { t } = useText();
  const time = useTime();
  const detail = useLoad(() => api.saleDetail(id));
  const text = (m: Moment) =>
    m.kind === "status" ? t.statuses[m.status] : { payment: t.received, sent: t.sent, sending: t.sending }[m.kind](m.amount);
  return (
    <Loaded of={detail}>
      {(d) => (
        <>
          {d.sale.fee !== null && <p className="note">{t.split(d.sale.fee, d.sale.net!)}</p>}
          <ol className="story">
            {timelineOf(d).map((m, i) => (
              <li key={i} className={m.at === null ? "next" : undefined}>
                <span>{text(m)}</span>
                {m.at && <small>{time(m.at)}</small>}
                {m.hash && (
                  <a href={`${EXPLORER}/${m.hash}`} target="_blank" rel="noreferrer">
                    {t.seeOnStellar}
                  </a>
                )}
              </li>
            ))}
          </ol>
          <p className="note data">{d.sale.id}</p>
        </>
      )}
    </Loaded>
  );
}
