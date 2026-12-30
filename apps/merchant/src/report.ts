import type { Report, SaleDetail } from "./api";

export const PRESETS = ["today", "week", "month_30", "this_month", "custom"] as const;
export type Preset = (typeof PRESETS)[number];
/** Days as `YYYY-MM-DD`, both included. */
export interface Period {
  from: string;
  to: string;
}

const DAY_MS = 86_400_000;
const plus = (day: string, days: number) => new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);

/** The date on the calendar of the person, not the one in UTC. */
export function dayOf(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

export function periodOf(preset: Exclude<Preset, "custom">, today: string): Period {
  if (preset === "this_month") return { from: `${today.slice(0, 7)}-01`, to: today };
  return { from: plus(today, { today: 0, week: -6, month_30: -29 }[preset]), to: today };
}

/** How much it changed, in whole percent. Null when there was nothing before to compare with. */
export function changeOf(now: string | number, before: string | number): number | null {
  return Number(before) === 0 ? null : Math.round((Number(now) / Number(before) - 1) * 100);
}

export interface Bucket {
  from: string;
  to: string;
  collected: number;
  sales: number;
}

/** One column per day, week or month, so that they always fit on a phone. */
export function bucketsOf(days: Report["by_day"]): Bucket[] {
  const keyOf =
    days.length <= 31
      ? (_: string, i: number) => i
      : days.length <= 183
        ? (_: string, i: number) => Math.floor(i / 7)
        : (date: string) => date.slice(0, 7);
  const buckets = new Map<string | number, Bucket>();
  days.forEach(({ date, collected, sales }, i) => {
    const key = keyOf(date, i);
    const bucket = buckets.get(key) ?? { from: date, to: date, collected: 0, sales: 0 };
    buckets.set(key, { ...bucket, to: date, collected: bucket.collected + Number(collected), sales: bucket.sales + sales });
  });
  return [...buckets.values()];
}

/** The top of the axis: the next 1, 2, 4 or 10 of its size, whose half is also a round number. */
export function axisTop(max: number): number {
  if (max <= 0) return 1;
  const size = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 4, 10].map((n) => n * size).find((top) => top >= max)!;
}

export type Moment = { at: string | null; hash: string | null } & (
  | { kind: "status"; status: SaleDetail["sale"]["status"] }
  | { kind: "payment" | "sent" | "sending"; amount: string }
);

/** All that happened with a sale, in order. What has not happened yet goes last. */
export function timelineOf({ events, payments, payouts }: SaleDetail): Moment[] {
  const moments: Moment[] = [
    ...events.map((e) => ({ kind: "status" as const, status: e.to_status, at: e.at, hash: null })),
    ...payments.map((p) => ({ kind: "payment" as const, amount: p.amount, at: p.at, hash: p.transaction_hash })),
    ...payouts.map((p) => ({
      kind: p.confirmed_at ? ("sent" as const) : ("sending" as const),
      amount: p.net,
      at: p.confirmed_at,
      hash: p.transaction_hash,
    })),
  ];
  const time = (m: Moment) => (m.at === null ? Infinity : Date.parse(m.at));
  return moments.sort((a, b) => (time(a) === time(b) ? 0 : time(a) - time(b)));
}
