import assert from "node:assert/strict";
import test from "node:test";
import { baselineUnitChanges, compareExternalWindows, customPeriod, enoughWholeDays, previousPeriod, spendTotals } from "../ui/app/lib/trendPlanning";
import { loadTrendBaseline, splitTrendDays } from "../ui/app/lib/loadTrendBaseline";
import { DAY_MS } from "../ui/app/lib/windowSlices";
import { createMemorySliceStore } from "../ui/app/lib/sliceStore";
import type { Slice } from "../ui/app/lib/windowSlices";
import type { TrendByBucketRow } from "../ui/app/types/overview";

const day = (date: string) => date + "T00:00:00.000Z";
const range = (from: string, to: string): Slice => ({ from: day(from), to: day(to) });
const clock = Date.parse(day("2025-01-01"));
const row = (date: string, estimatedCostUsd: number, overrides: Partial<TrendByBucketRow> = {}): TrendByBucketRow => ({
  day: day(date), bucketName: "synthetic", dataType: "Logs", costType: "Query", estimatedCostUsd, unit: "GiB",
  quantity: 2, includedQuantity: 0, isRWIQ: false, ...overrides,
});
const dates = (start: number, count: number, cost: number) =>
  Array.from({ length: count }, (_, i) => row("2024-02-" + String(start + i).padStart(2, "0"), cost));

test("previous period preserves the absolute duration; custom dates include the through date and reject future or oversized windows", () => {
  assert.deepEqual(previousPeriod(range("2024-03-01", "2024-03-06")), range("2024-02-25", "2024-03-01"));
  assert.deepEqual(customPeriod("2024-02-26", "2024-02-29", clock), range("2024-02-26", "2024-03-01"));
  assert.equal(customPeriod("2024-02-30", "2024-03-05", clock), null);
  assert.equal(customPeriod("2025-01-01", "2025-01-01", clock), null);
  assert.equal(customPeriod("2020-01-01", "2024-01-01", clock), null);
  assert.equal(enoughWholeDays({ from: "2024-02-01T01:00:00Z", to: day("2024-02-05") }), false);
});

test("custom movers accept overlapping ranges and include entries new to either period", () => {
  const initial = dates(1, 4, 4);
  const later = [...dates(2, 4, 2), row("2024-02-03", 15, { bucketName: "added" })];
  const comparison = compareExternalWindows(initial, later, range("2024-02-01", "2024-02-05"), range("2024-02-02", "2024-02-06"), "Logs", "Query");
  assert.equal(comparison?.changeUsd, 7);
  assert.deepEqual(comparison?.movers.map(m => [m.name, m.changeUsd]), [["added", 15], ["synthetic", -8]]);
  assert.equal(comparison?.firstTo, "2024-02-04");
  assert.equal(compareExternalWindows(initial.slice(0, 2), later, range("2024-02-01", "2024-02-10"), range("2024-02-02", "2024-02-06"), "Logs", "Query"), null);
  assert.equal(compareExternalWindows([], later, range("2024-02-01", "2024-02-05"), range("2024-02-02", "2024-02-06"), "Logs", "Query"), null);
});

test("baseline spend includes priced data points; GiB unit cost only uses billed GiB rows", () => {
  const rows = [row("2024-02-01", 10), row("2024-02-01", 20, { costType: "Ingest & Process" }),
    row("2024-02-01", 100, { costType: "Ingest & Process", unit: "data points" })];
  assert.deepEqual(spendTotals(rows), { grail: 130, query: 10, ingest: 120, retain: 0 });
  assert.deepEqual(baselineUnitChanges(rows, { query: 10, ingest: 5, retain: 0 }), { query: 100, ingest: -50, retain: null });
});

test("baseline retries cut only at UTC midnight; complete window contains each bucket/app billing day exactly once", async () => {
  const window = range("2024-02-01", "2024-02-16");
  const seen: Slice[] = [];
  const getDays = (slice: Slice) => {
    const rows: string[] = [];
    for (let t = Date.parse(slice.from); t < Date.parse(slice.to); t += DAY_MS) rows.push(new Date(t).toISOString().slice(0, 10));
    return rows;
  };
  const result = await loadTrendBaseline(window, async slice => {
    if (Date.parse(slice.to) - Date.parse(slice.from) > 3 * DAY_MS) throw new Error("retry");
    seen.push(slice);
    return { extendedTraceIngest: false, rows: getDays(slice).map(d => row(d, 1, { costType: "Retain", unit: "GiB-day" })) };
  }, async slice => getDays(slice).map(d => ({ day: day(d), dataType: "Logs", costUsd: 2, billedGiB: 1, attribution: "API", queries: 1 })),
  createMemorySliceStore(), new AbortController().signal, e => e instanceof Error && e.message === "retry", () => {});
  assert.ok(seen.length > 3);
  assert.ok(seen.every(s => s.from.endsWith("T00:00:00.000Z") && s.to.endsWith("T00:00:00.000Z")));
  assert.equal(result.length, 30);
  assert.equal(spendTotals(result).grail, 45);
  assert.equal(splitTrendDays({ from: "2024-02-01T01:00:00Z", to: "2024-02-01T22:00:00Z" }), null);
});
