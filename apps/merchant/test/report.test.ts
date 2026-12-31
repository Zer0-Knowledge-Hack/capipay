import { expect, test } from "bun:test";
import { axisTop, bucketsOf, changeOf, periodOf, timelineOf } from "../src/report";

test("a period ends today and includes its first day", () => {
  expect(periodOf("today", "2026-03-01")).toEqual({ from: "2026-03-01", to: "2026-03-01" });
  expect(periodOf("week", "2026-03-01")).toEqual({ from: "2026-02-23", to: "2026-03-01" });
  expect(periodOf("month_30", "2026-03-01")).toEqual({ from: "2026-01-31", to: "2026-03-01" });
  expect(periodOf("this_month", "2026-03-15")).toEqual({ from: "2026-03-01", to: "2026-03-15" });
});

test("a change needs something before to compare with", () => {
  expect([changeOf("15.00", "10.00"), changeOf("5.00", "10.00"), changeOf(3, 3), changeOf("5.00", "0.00")]).toEqual([50, -50, 0, null]);
});

test("a long period has fewer columns, and none of its money is lost", () => {
  const days = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), collected: "1.00", sales: 2 }));
  for (const [count, columns] of [
    [1, 1],
    [31, 31],
    [32, 5],
    [90, 13],
    [365, 12],
  ] as const) {
    const buckets = bucketsOf(days(count));
    expect(buckets).toHaveLength(columns);
    expect([buckets.reduce((sum, b) => sum + b.collected, 0), buckets.reduce((sum, b) => sum + b.sales, 0)]).toEqual([count, count * 2]);
    expect([buckets[0]!.from, buckets.at(-1)!.to]).toEqual([days(count)[0]!.date, days(count).at(-1)!.date]);
  }
});

test("the axis ends in a round number that holds the highest column", () => {
  expect([0, 0.3, 1, 7, 15, 38, 41, 1200].map(axisTop).map((n) => Number(n.toFixed(4)))).toEqual([1, 0.4, 1, 10, 20, 40, 100, 2000]);
});

test("the story of a sale is in order, and what is on its way goes last", () => {
  const story = timelineOf({
    sale: {} as never,
    events: [
      { from_status: null, to_status: "created", at: "2026-12-10T12:00:00Z" },
      { from_status: "pending", to_status: "paid", at: "2026-12-10T12:00:07Z" },
    ],
    payments: [{ amount: "10.00", transaction_hash: "in", at: "2026-12-10T12:00:05Z" }],
    payouts: [
      { gross: "5.00", fee: "0.05", net: "4.95", status: "pending", transaction_hash: null, confirmed_at: null },
      { gross: "5.00", fee: "0.05", net: "4.94", status: "confirmed", transaction_hash: "out", confirmed_at: "2026-12-10T12:00:20Z" },
    ],
  });
  expect(story.map((m) => [m.kind, m.hash])).toEqual([
    ["status", null],
    ["payment", "in"],
    ["status", null],
    ["sent", "out"],
    ["sending", null],
  ]);
});
