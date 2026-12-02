import test from "node:test";
import assert from "node:assert/strict";
import { compareHalves, MIN_COMPARE_DAYS, unitCostChange, type HalfMover, type HalvesComparison } from "../ui/app/lib/trendCompare";
import type { TrendByBucketRow } from "../ui/app/types/overview";

// Day n of November 2026 (UTC), as the R3 rows carry it.
const dayIso = (n: number) => `2026-11-${String(n).padStart(2, "0")}T00:00:00.000Z`;
const date = (n: number) => dayIso(n).slice(0, 10);
const row = (day: number, bucketName: string, estimatedCostUsd: number, over: Partial<TrendByBucketRow> = {}): TrendByBucketRow => ({
  day: dayIso(day),
  bucketName,
  dataType: "Logs",
  costType: "Ingest & Process",
  quantity: 1,
  unit: "GiB",
  includedQuantity: 0,
  estimatedCostUsd,
  isRWIQ: false,
  ...over,
});
/** One row per day for days from..to, all the same cost. */
const daily = (from: number, to: number, bucketName: string, cost: number, over: Partial<TrendByBucketRow> = {}) =>
  Array.from({ length: to - from + 1 }, (_, i) => row(from + i, bucketName, cost, over));
const compare = (...args: Parameters<typeof compareHalves>): HalvesComparison => {
  const result = compareHalves(...args);
  assert.ok(result, "expected a comparison, got null");
  return result;
};
const mover = (result: HalvesComparison, name: string): HalfMover => {
  const found = result.movers.find((item) => item.name === name);
  assert.ok(found, `mover ${name} missing`);
  return found;
};

test("14 whole days: halves are days 1-7 and 8-14, with totals and change", () => {
  const result = compare([...daily(1, 7, "app_logs", 10), ...daily(8, 14, "app_logs", 20)], "Logs", "Ingest & Process");
  assert.equal(result.firstFrom, date(1));
  assert.equal(result.firstTo, date(7));
  assert.equal(result.secondFrom, date(8));
  assert.equal(result.secondTo, date(14));
  assert.equal(result.firstTotalUsd, 70);
  assert.equal(result.secondTotalUsd, 140);
  assert.equal(result.changeUsd, 70);
  assert.equal(result.changePercent, 100);
  assert.equal(result.droppedPartialDay, false);
  assert.equal(result.droppedMiddleDay, false);
});

test("an odd number of days drops the middle day so the halves are 3 days each", () => {
  // Day 4 (the middle) costs 15 and must be in neither half. The last day (10) is not partial: the other
  // days average 65 / 6, and 10 >= 0.6 * 10.83. (A much costlier middle day would make day 7 look partial.)
  const result = compare([...daily(1, 3, "app_logs", 10), row(4, "app_logs", 15), ...daily(5, 7, "app_logs", 10)], "Logs", "Ingest & Process");
  assert.equal(result.droppedMiddleDay, true);
  assert.equal(result.droppedPartialDay, false);
  assert.equal(result.firstFrom, date(1));
  assert.equal(result.firstTo, date(3));
  assert.equal(result.secondFrom, date(5));
  assert.equal(result.secondTo, date(7));
  assert.equal(result.firstTotalUsd, 30);
  assert.equal(result.secondTotalUsd, 30);
  assert.equal(result.changeUsd, 0);
  assert.equal(result.changePercent, 0);
});

test("a partial last day (under 60% of the other days' average) is in neither half", () => {
  // Days 1-8 cost 10, day 9 costs 2 (< 0.6 * 10): 8 days remain, halves 1-4 and 5-8.
  const result = compare([...daily(1, 8, "app_logs", 10), row(9, "app_logs", 2)], "Logs", "Ingest & Process");
  assert.equal(result.droppedPartialDay, true);
  assert.equal(result.droppedMiddleDay, false);
  assert.equal(result.firstTo, date(4));
  assert.equal(result.secondFrom, date(5));
  assert.equal(result.secondTo, date(8));
  assert.equal(result.firstTotalUsd, 40);
  assert.equal(result.secondTotalUsd, 40);
  assert.equal(mover(result, "app_logs").secondUsd, 40);
});

test("a last day at 60% or more of the average is kept", () => {
  // Days 1-7 cost 10, day 8 costs 7 (not < 6): 8 days, halves 1-4 and 5-8.
  const result = compare([...daily(1, 7, "app_logs", 10), row(8, "app_logs", 7)], "Logs", "Ingest & Process");
  assert.equal(result.droppedPartialDay, false);
  assert.equal(result.secondTo, date(8));
  assert.equal(result.secondTotalUsd, 37);
});

test("fewer than MIN_COMPARE_DAYS days after dropping => null", () => {
  assert.equal(MIN_COMPARE_DAYS, 4);
  // 4 days, the last one partial: 3 whole days remain.
  assert.equal(compareHalves([...daily(1, 3, "app_logs", 10), row(4, "app_logs", 1)], "Logs", "Ingest & Process"), null);
  // 3 whole days.
  assert.equal(compareHalves(daily(1, 3, "app_logs", 10), "Logs", "Ingest & Process"), null);
  // Exactly 4 whole days is enough.
  assert.ok(compareHalves(daily(1, 4, "app_logs", 10), "Logs", "Ingest & Process"));
});

test("no rows for the selected data type and cost type => null", () => {
  const rows = daily(1, 14, "app_logs", 10);
  assert.equal(compareHalves(rows, "Traces", "Ingest & Process"), null);
  assert.equal(compareHalves(rows, "Logs", "Retain"), null);
  assert.equal(compareHalves([], "Logs", "Ingest & Process"), null);
});

test("movers are sorted by absolute dollar change, ties by name, limited by topN", () => {
  // Days 1-2 are the first half, 3-4 the second. Day costs 56, 40, 67, 50: no partial day.
  const rows = [
    row(1, "big", 10), row(2, "big", 10), row(3, "big", 50), row(4, "big", 50), // +80
    row(1, "drop", 30), row(2, "drop", 30), // -60
    row(1, "tieB", 5), row(3, "tieB", 10), // +5
    row(1, "tieA", 10), row(3, "tieA", 5), // -5
    row(1, "small", 1), row(3, "small", 2), // +1
  ];
  const all = compare(rows, "Logs", "Ingest & Process");
  assert.deepEqual(all.movers.map((item) => item.name), ["big", "drop", "tieA", "tieB", "small"]);
  assert.deepEqual(all.movers.map((item) => item.changeUsd), [80, -60, -5, 5, 1]);
  const top = compare(rows, "Logs", "Ingest & Process", 4);
  assert.deepEqual(top.movers.map((item) => item.name), ["big", "drop", "tieA", "tieB"]);
  assert.deepEqual(compare(rows, "Logs", "Ingest & Process", 0).movers, []);
});

test("qtyChangePercent, and buckets present in only one half", () => {
  // Day costs 9, 5, 12, 10: no partial day. Halves are days 1-2 and 3-4.
  const rows = [
    row(1, "grow", 5, { quantity: 50 }), row(2, "grow", 5, { quantity: 50 }),
    row(3, "grow", 10, { quantity: 75 }), row(4, "grow", 10, { quantity: 75 }),
    row(3, "new", 2, { quantity: 20 }),
    row(1, "gone", 4, { quantity: 40 }),
  ];
  const result = compare(rows, "Logs", "Ingest & Process");
  assert.deepEqual(result.movers.map((item) => item.name), ["grow", "gone", "new"]);
  assert.deepEqual(mover(result, "grow"), {
    name: "grow", firstUsd: 10, secondUsd: 20, changeUsd: 10, firstQty: 100, secondQty: 150, qtyChangePercent: 50,
  });
  // Only in the second half: 0 in the first, and no volume to compare against.
  assert.deepEqual(mover(result, "new"), {
    name: "new", firstUsd: 0, secondUsd: 2, changeUsd: 2, firstQty: 0, secondQty: 20, qtyChangePercent: null,
  });
  // Only in the first half: 0 in the second.
  assert.deepEqual(mover(result, "gone"), {
    name: "gone", firstUsd: 4, secondUsd: 0, changeUsd: -4, firstQty: 40, secondQty: 0, qtyChangePercent: -100,
  });
});

test("changePercent is null when the first half cost nothing", () => {
  // Day costs 0, 0, 10, 10: the last day is not partial (10 >= 0.6 * 10/3).
  const result = compare([...daily(1, 2, "app_logs", 0), ...daily(3, 4, "app_logs", 10)], "Logs", "Ingest & Process");
  assert.equal(result.firstTotalUsd, 0);
  assert.equal(result.secondTotalUsd, 20);
  assert.equal(result.changeUsd, 20);
  assert.equal(result.changePercent, null);
});

test("rows of other data types and cost types are ignored", () => {
  const rows = [
    ...daily(1, 2, "app_logs", 10), ...daily(3, 4, "app_logs", 15),
    ...daily(1, 4, "spans", 1000, { dataType: "Traces" }),
    ...daily(1, 4, "app_logs", 500, { costType: "Retain", unit: "GiB-day" }),
    ...daily(1, 4, "app_logs", 300, { costType: "Query" }),
  ];
  const result = compare(rows, "Logs", "Ingest & Process");
  assert.equal(result.firstTotalUsd, 20);
  assert.equal(result.secondTotalUsd, 30);
  assert.equal(result.changePercent, 50);
  assert.equal(result.unit, "GiB");
  assert.deepEqual(result.movers.map((item) => item.name), ["app_logs"]);
});

test("unit comes from the rows: GiB-day for Retain", () => {
  const retain = compare(daily(1, 4, "app_logs", 10, { costType: "Retain", unit: "GiB-day", quantity: 300 }), "Logs", "Retain");
  assert.equal(retain.unit, "GiB-day");
  assert.equal(mover(retain, "app_logs").firstQty, 600);
  const ingest = compare(daily(1, 4, "app_logs", 10), "Logs", "Ingest & Process");
  assert.equal(ingest.unit, "GiB");
});

test("unitCostChange: cost per GiB, second half against first half, in percent", () => {
  // First half $1 per GiB, second half $3 per GiB.
  const rows = [...daily(1, 7, "app_logs", 10, { quantity: 10 }), ...daily(8, 14, "app_logs", 30, { quantity: 10 })];
  assert.equal(unitCostChange(rows, "Ingest & Process"), 200);
  const cheaper = [...daily(1, 7, "app_logs", 30, { quantity: 10 }), ...daily(8, 14, "app_logs", 15, { quantity: 10 })];
  assert.equal(unitCostChange(cheaper, "Ingest & Process"), -50);
});

test("unitCostChange: rows measured in data points are left out", () => {
  const rows = [
    ...daily(1, 7, "app_logs", 10, { quantity: 10 }),
    ...daily(8, 14, "app_logs", 30, { quantity: 10 }),
    ...daily(1, 14, "metrics", 1000, { dataType: "Metrics", unit: "data points", quantity: 5 }),
  ];
  assert.equal(unitCostChange(rows, "Ingest & Process"), 200);
});

test("unitCostChange: data types are weighted by volume, not averaged", () => {
  const first = [...daily(1, 7, "logs", 10, { quantity: 10 }), ...daily(1, 7, "traces", 10, { dataType: "Traces", quantity: 40 })];
  const second = [...daily(8, 14, "logs", 10, { quantity: 10 }), ...daily(8, 14, "traces", 40, { dataType: "Traces", quantity: 40 })];
  // First half 140 / 350 = 0.4 per GiB, second half 350 / 350 = 1 per GiB: +150%.
  const change = unitCostChange([...first, ...second], "Ingest & Process");
  assert.ok(change !== null && Math.abs(change - 150) < 1e-9, `got ${change}`);
});

test("unitCostChange: Retain rows in GiB-day", () => {
  const rows = [
    ...daily(1, 7, "app_logs", 5, { costType: "Retain", unit: "GiB-day" }),
    ...daily(8, 14, "app_logs", 10, { costType: "Retain", unit: "GiB-day" }),
  ];
  assert.equal(unitCostChange(rows, "Retain"), 100);
});

test("unitCostChange: null when it cannot be worked out", () => {
  // Fewer than MIN_COMPARE_DAYS whole days.
  assert.equal(unitCostChange(daily(1, MIN_COMPARE_DAYS - 1, "app_logs", 10), "Ingest & Process"), null);
  // No rows of the asked cost type.
  assert.equal(unitCostChange(daily(1, 14, "app_logs", 10), "Retain"), null);
  // A half with no billed volume.
  const noSecondVolume = [...daily(1, 7, "app_logs", 10), ...daily(8, 14, "app_logs", 10, { quantity: 0 })];
  assert.equal(unitCostChange(noSecondVolume, "Ingest & Process"), null);
  const noFirstVolume = [...daily(1, 7, "app_logs", 10, { quantity: 0 }), ...daily(8, 14, "app_logs", 10)];
  assert.equal(unitCostChange(noFirstVolume, "Ingest & Process"), null);
});
