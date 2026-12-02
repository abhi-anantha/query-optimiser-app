import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_LOGS_SHARE_THRESHOLD, billedRetainByBucket, licensingFitRows, type LicensingFitRow } from "../ui/app/lib/bucketLicensingFit";
import type { StoredBucket } from "../ui/app/lib/bucketStorage";
import type { BucketScanResult } from "../ui/app/lib/bucketQueryScan";
import type { TrendByBucketRow } from "../ui/app/types/overview";

// Over 10 days: usage = stored * 0.01 + scanned * 0.01; RwIQ = stored * 0.03; difference = 0.01 * scanned - 0.02 * stored.
const rates = { retain: 0.001, query: 0.01, retainIncluded: 0.003 };
const days = 10;

const bucket = (bucketName: string, over: Partial<StoredBucket> = {}): StoredBucket =>
  ({ bucketName, table: "logs", retentionDays: 30, includedQueryLimitDays: 0, storedGiB: 100, ...over });
const scanResult = (entries: Record<string, number | null>): BucketScanResult => ({
  period: { from: "2026-11-01T00:00:00.000Z", to: "2026-11-11T00:00:00.000Z" },
  rows: Object.entries(entries).map(([bucketName, queryScannedGiB]) => ({ bucketName, table: "logs", queryScannedGiB, records: 1 })),
});
const run = (buckets: StoredBucket[], scans: BucketScanResult | undefined, over: Partial<Parameters<typeof licensingFitRows>[0]> = {}) =>
  licensingFitRows({ buckets, scans, scansUnavailable: false, rates, days, ...over });
const byName = (rows: LicensingFitRow[], name: string) => {
  const row = rows.find((item) => item.bucketName === name);
  assert.ok(row, `row ${name} missing`);
  return row;
};
const near = (actual: number | null, expected: number) => {
  assert.ok(actual !== null, `expected ${expected}, got null`);
  assert.ok(Math.abs(actual - expected) < 1e-9, `expected ${expected}, got ${actual}`);
};

test("usage-based bucket where RwIQ is cheaper => consider-rwiq, with costs and ratio", () => {
  const row = byName(run([bucket("app_logs")], scanResult({ app_logs: 500 })), "app_logs");
  assert.equal(row.verdict, "consider-rwiq");
  assert.equal(row.verdictLabel, "Consider RwIQ");
  assert.equal(row.currentModel, "usage");
  assert.equal(row.scannedGiB, 500);
  near(row.scanToStoredRatio, 5);
  near(row.usageCostUsd, 6);
  near(row.rwiqCostUsd, 3);
  near(row.differenceUsd, 3);
});

test("usage-based bucket where usage is cheaper or equal => keep-usage", () => {
  const rows = run([bucket("cheap"), bucket("tie")], scanResult({ cheap: 50, tie: 200 }));
  const cheap = byName(rows, "cheap");
  assert.equal(cheap.verdict, "keep-usage");
  assert.equal(cheap.verdictLabel, "Keep usage-based");
  near(cheap.differenceUsd, -1.5);
  const tie = byName(rows, "tie");
  assert.equal(tie.verdict, "keep-usage");
  near(tie.differenceUsd, 0);
});

test("RwIQ on with retention <= 35 => keep-rwiq, or consider-usage when it costs more", () => {
  const rows = run([
    bucket("rwiq_good", { includedQueryLimitDays: 30 }),
    bucket("rwiq_bad", { includedQueryLimitDays: 30 }),
    bucket("rwiq_noscan", { includedQueryLimitDays: 30 }),
  ], scanResult({ rwiq_good: 500, rwiq_bad: 10 }));
  const good = byName(rows, "rwiq_good");
  assert.equal(good.verdict, "keep-rwiq");
  assert.equal(good.verdictLabel, "Keep RwIQ");
  assert.equal(good.currentModel, "rwiq");
  near(good.differenceUsd, 3);
  const bad = byName(rows, "rwiq_bad");
  assert.equal(bad.verdict, "consider-usage");
  assert.equal(bad.verdictLabel, "Consider usage-based");
  near(bad.differenceUsd, -1.9);
  const noScan = byName(rows, "rwiq_noscan");
  assert.equal(noScan.verdict, "keep-rwiq");
  assert.equal(noScan.differenceUsd, null);
});

test("retention exactly 35 is whole-bucket evaluable; 36 needs a split", () => {
  const rows = run([
    bucket("r35", { retentionDays: 35 }),
    bucket("r36", { retentionDays: 36 }),
    bucket("r36_rwiq", { retentionDays: 36, includedQueryLimitDays: 20 }),
  ], scanResult({ r35: 500, r36: 500, r36_rwiq: 500 }));
  assert.equal(byName(rows, "r35").verdict, "consider-rwiq");
  near(byName(rows, "r35").differenceUsd, 3);
  const r36 = byName(rows, "r36");
  assert.equal(r36.verdictLabel, "Consider 35 included days");
  near(r36.usageCostUsd, 6);
  near(r36.rwiqCostUsd, 3 + 3 / 36);
  near(r36.differenceUsd, 3 * 35 / 36);
  assert.equal(byName(rows, "r36_rwiq").verdictLabel, "Consider 35 included days");
});

test("default_logs at exactly the threshold share => route-out-of-default; just under => not-eligible", () => {
  assert.equal(DEFAULT_LOGS_SHARE_THRESHOLD, 0.2);
  const at = byName(run([bucket("default_logs", { storedGiB: 20 }), bucket("app_logs", { storedGiB: 80 })], scanResult({ default_logs: 1000 })), "default_logs");
  assert.equal(at.verdict, "route-out-of-default");
  assert.equal(at.verdictLabel, "Route to purpose buckets");
  assert.equal(at.differenceUsd, null);
  assert.equal(at.scannedGiB, 1000);
  const under = byName(run([bucket("default_logs", { storedGiB: 19.99 }), bucket("app_logs", { storedGiB: 80 })], scanResult({ default_logs: 1000 })), "default_logs");
  assert.equal(under.verdict, "not-eligible");
  assert.equal(under.verdictLabel, "Not eligible: default or built-in bucket");
  assert.equal(under.differenceUsd, null);
});

test("default_logs share ignores excluded and non-log buckets; zero total storage is not route-out", () => {
  const rows = run([
    bucket("default_logs", { storedGiB: 20 }),
    bucket("app_logs", { storedGiB: 80 }),
    bucket("default_database_monitoring", { storedGiB: 10000 }),
    bucket("default_spans", { table: "spans", storedGiB: 10000 }),
  ], undefined);
  assert.equal(byName(rows, "default_logs").verdict, "route-out-of-default");
  const empty = run([bucket("default_logs", { storedGiB: 0 }), bucket("app_logs", { storedGiB: 0 })], undefined);
  assert.equal(byName(empty, "default_logs").verdict, "not-eligible");
  const unreported = run([bucket("default_logs", { storedGiB: null }), bucket("app_logs", { storedGiB: 80 })], undefined);
  assert.equal(byName(unreported, "default_logs").verdict, "not-eligible");
});

test("ineligible reasons are reported with a lowercased reason", () => {
  const rows = run([
    bucket("dt_internal"),
    bucket("short_retention", { retentionDays: 7 }),
  ], scanResult({ dt_internal: 500, short_retention: 500 }));
  const dt = byName(rows, "dt_internal");
  assert.equal(dt.verdict, "not-eligible");
  assert.equal(dt.verdictLabel, "Not eligible: default or built-in bucket");
  assert.equal(dt.differenceUsd, null);
  const short = byName(rows, "short_retention");
  assert.equal(short.verdict, "not-eligible");
  assert.equal(short.verdictLabel, "Not eligible: retention below 10 days");
  assert.equal(short.differenceUsd, null);
});

test("unreported configuration => unknown with 'Configuration not reported'", () => {
  const rows = run([
    bucket("no_retention", { retentionDays: null }),
    bucket("no_k", { includedQueryLimitDays: null }),
  ], scanResult({ no_retention: 500, no_k: 500 }));
  const noRetention = byName(rows, "no_retention");
  assert.equal(noRetention.verdict, "unknown");
  assert.equal(noRetention.verdictLabel, "Configuration not reported");
  const noK = byName(rows, "no_k");
  assert.equal(noK.verdict, "unknown");
  assert.equal(noK.verdictLabel, "Configuration not reported");
  assert.equal(noK.currentModel, "unknown");
  assert.equal(noK.includedQueryLimitDays, null);
});

test("rates null => no costs; usage bucket is unknown 'Rates unavailable'", () => {
  const row = byName(run([bucket("app_logs")], scanResult({ app_logs: 500 }), { rates: null }), "app_logs");
  assert.equal(row.verdict, "unknown");
  assert.equal(row.verdictLabel, "Rates unavailable");
  assert.equal(row.usageCostUsd, null);
  assert.equal(row.rwiqCostUsd, null);
  assert.equal(row.differenceUsd, null);
  assert.equal(row.scannedGiB, 500);
  near(row.scanToStoredRatio, 5);
});

test("scansUnavailable treats every scan as null even when scan data is present", () => {
  const rows = run([bucket("app_logs"), bucket("rwiq", { includedQueryLimitDays: 15 })], scanResult({ app_logs: 500, rwiq: 500 }), { scansUnavailable: true });
  const app = byName(rows, "app_logs");
  assert.equal(app.scannedGiB, null);
  assert.equal(app.scanToStoredRatio, null);
  assert.equal(app.usageCostUsd, null);
  near(app.rwiqCostUsd, 3);
  assert.equal(app.differenceUsd, null);
  assert.equal(app.verdict, "unknown");
  assert.equal(app.verdictLabel, "Scan query failed");
  const rwiq = byName(rows, "rwiq");
  assert.equal(rwiq.verdict, "unknown");
  assert.equal(rwiq.differenceUsd, null);
});

test("a bucket missing from the scan result has null scannedGiB", () => {
  const rows = run([bucket("app_logs"), bucket("other_logs")], scanResult({ other_logs: 500 }));
  const missing = byName(rows, "app_logs");
  assert.equal(missing.scannedGiB, null);
  assert.equal(missing.scanToStoredRatio, null);
  assert.equal(missing.usageCostUsd, null);
  assert.equal(missing.verdict, "unknown");
  assert.equal(byName(rows, "other_logs").verdict, "consider-rwiq");
  assert.equal(byName(run([bucket("app_logs")], undefined), "app_logs").scannedGiB, null);
});

test("zero stored GiB gives a null ratio", () => {
  const row = byName(run([bucket("empty_logs", { storedGiB: 0 })], scanResult({ empty_logs: 5 })), "empty_logs");
  assert.equal(row.scanToStoredRatio, null);
  near(row.differenceUsd, 0.05);
  assert.equal(row.verdict, "consider-rwiq");
  const unreported = byName(run([bucket("none", { storedGiB: null })], scanResult({ none: 5 })), "none");
  assert.equal(unreported.scanToStoredRatio, null);
  assert.equal(unreported.differenceUsd, null);
});

test("non-log tables and default_database_monitoring are excluded", () => {
  const rows = run([
    bucket("app_logs"),
    bucket("default_database_monitoring"),
    bucket("app_spans", { table: "spans" }),
    bucket("app_events", { table: "events" }),
  ], undefined);
  assert.deepEqual(rows.map((row) => row.bucketName), ["app_logs"]);
});

test("sorted by potential saving desc (no saving last), then stored GiB desc (nulls last), then name", () => {
  const rows = run([
    bucket("z_null_small", { storedGiB: 5 }),
    bucket("b_null_none", { storedGiB: null }),
    bucket("a_null_none", { storedGiB: null }),
    bucket("big_saving"),
    bucket("negative"),
    bucket("small_saving"),
    bucket("y_null_big", { storedGiB: 500 }),
    bucket("m_null_big", { storedGiB: 500 }),
  ], scanResult({ big_saving: 1000, negative: 10, small_saving: 300 }));
  assert.deepEqual(rows.map((row) => row.bucketName), [
    // "negative" is keep-usage: no saving, so it sorts by its stored size (100) among the others.
    "big_saving", "small_saving", "m_null_big", "y_null_big", "negative", "z_null_small", "a_null_none", "b_null_none",
  ]);
});

test("days are passed through to the cost estimate", () => {
  const row = byName(run([bucket("app_logs")], scanResult({ app_logs: 500 }), { days: 20 }), "app_logs");
  near(row.usageCostUsd, 7);
  near(row.rwiqCostUsd, 6);
  near(row.differenceUsd, 1);
  const zero = byName(run([bucket("app_logs")], scanResult({ app_logs: 500 }), { days: 0 }), "app_logs");
  assert.equal(zero.usageCostUsd, null);
  assert.equal(zero.verdict, "unknown");
});

// ---- Billed Retain (overviewTrendByBucket rows) ----
// Billed basis: usage = G * 0.001 + scanned * 0.01; RwIQ = G * 0.003; difference = 0.01 * scanned - 0.002 * G.

const retainRow = (bucketName: string, day: string, quantity: number, isRWIQ: boolean, over: Partial<TrendByBucketRow> = {}): TrendByBucketRow => ({
  day: `2026-11-${day}T00:00:00.000Z`, bucketName, dataType: "Logs", costType: "Retain", quantity, unit: "GiB-day",
  includedQuantity: 0, estimatedCostUsd: quantity * (isRWIQ ? 0.003 : 0.001), isRWIQ, ...over,
});

test("billedRetainByBucket sums both tier rows of a day and ignores non-Retain, non-Logs and zero rows", () => {
  const billed = billedRetainByBucket([
    retainRow("split_logs", "02", 500, true),
    retainRow("split_logs", "01", 300, true),
    retainRow("split_logs", "01", 200, false),
    retainRow("split_logs", "01", 999, false, { costType: "Query", unit: "GiB" }),
    retainRow("split_logs", "01", 999, false, { dataType: "Traces" }),
    retainRow("split_logs", "03", 0, false),
    retainRow("zero_logs", "01", 0, true),
  ]);
  assert.deepEqual([...billed.keys()], ["split_logs"]);
  const entry = billed.get("split_logs");
  assert.ok(entry);
  near(entry.rwiqGiBDays, 800);
  near(entry.standardGiBDays, 200);
  near(entry.rwiqCostUsd, 2.4);
  near(entry.standardCostUsd, 0.2);
  assert.deepEqual(entry.rwiqDays, ["2026-11-01", "2026-11-02"]);
  assert.deepEqual(entry.standardDays, ["2026-11-01"]);
  assert.equal(entry.lastDay, "2026-11-02");
});

test("setting says usage-based but billing is all RwIQ and usage is cheaper => consider-usage with a mismatch", () => {
  const billing = ["01", "02", "03", "04"].map((day) => retainRow("fdc-async", day, 250, true));
  const row = byName(run([bucket("fdc-async", { includedQueryLimitDays: 0 })], scanResult({ "fdc-async": 50 }), { billing }), "fdc-async");
  assert.equal(row.billingModel, "rwiq");
  assert.equal(row.settingModel, "usage");
  assert.equal(row.currentModel, "rwiq");
  assert.equal(row.settingMismatch, true);
  assert.equal(row.changedOn, null);
  near(row.billedGiBDays, 1000);
  near(row.billedRetainCostUsd, 3);
  near(row.usageCostUsd, 1.5);
  near(row.rwiqCostUsd, 3);
  near(row.differenceUsd, -1.5);
  assert.equal(row.verdict, "consider-usage");
  assert.equal(row.verdictLabel, "Consider usage-based");
});

test("billing usage-based where RwIQ is cheaper => consider-rwiq on billed GiB-days", () => {
  const billing = [retainRow("app_logs", "01", 600, false), retainRow("app_logs", "02", 400, false)];
  const row = byName(run([bucket("app_logs", { storedGiB: 5 })], scanResult({ app_logs: 500 }), { billing }), "app_logs");
  assert.equal(row.billingModel, "usage");
  assert.equal(row.settingMismatch, false);
  near(row.usageCostUsd, 6);
  near(row.rwiqCostUsd, 3);
  near(row.differenceUsd, 3);
  assert.equal(row.verdict, "consider-rwiq");
});

test("billing usage-based while the setting says RwIQ => usage verdicts with a mismatch", () => {
  const billing = [retainRow("app_logs", "01", 1000, false)];
  const row = byName(run([bucket("app_logs", { includedQueryLimitDays: 30 })], scanResult({ app_logs: 50 }), { billing }), "app_logs");
  assert.equal(row.currentModel, "usage");
  assert.equal(row.settingModel, "rwiq");
  assert.equal(row.settingMismatch, true);
  assert.equal(row.verdict, "keep-usage");
});

test("model changed mid-window => modelNow from the last day, changedOn its first day", () => {
  const toRwiq = [retainRow("to_rwiq", "01", 250, false), retainRow("to_rwiq", "02", 250, false),
    retainRow("to_rwiq", "03", 250, true), retainRow("to_rwiq", "04", 250, true)];
  const toUsage = [retainRow("to_usage", "01", 250, true), retainRow("to_usage", "02", 250, false),
    retainRow("to_usage", "03", 250, false)];
  const rows = run([bucket("to_rwiq", { includedQueryLimitDays: 30 }), bucket("to_usage", { includedQueryLimitDays: 30 })],
    scanResult({ to_rwiq: 500, to_usage: 500 }), { billing: [...toRwiq, ...toUsage] });
  const rwiq = byName(rows, "to_rwiq");
  assert.equal(rwiq.billingModel, "changed");
  assert.equal(rwiq.currentModel, "rwiq");
  assert.equal(rwiq.changedOn, "2026-11-03");
  assert.equal(rwiq.settingMismatch, false);
  near(rwiq.billedGiBDays, 1000);
  assert.equal(rwiq.verdict, "keep-rwiq");
  const usage = byName(rows, "to_usage");
  assert.equal(usage.billingModel, "changed");
  assert.equal(usage.currentModel, "usage");
  assert.equal(usage.changedOn, "2026-11-02");
  assert.equal(usage.settingMismatch, true);
  near(usage.differenceUsd, 5 - 0.002 * 750);
  assert.equal(usage.verdict, "consider-rwiq");
});

test("two or more days with both tier rows => split, counts as RwIQ, GiB-days summed over both tiers", () => {
  const billing = [retainRow("split_logs", "01", 300, true), retainRow("split_logs", "01", 200, false),
    retainRow("split_logs", "02", 300, true), retainRow("split_logs", "02", 200, false)];
  const rows = run([bucket("split_logs", { includedQueryLimitDays: 20 }), bucket("split_k0")], scanResult({ split_logs: 50, split_k0: 50 }),
    { billing: [...billing, ...billing.map((row) => ({ ...row, bucketName: "split_k0" }))] });
  const row = byName(rows, "split_logs");
  assert.equal(row.billingModel, "split");
  assert.equal(row.currentModel, "rwiq");
  assert.equal(row.settingMismatch, false);
  near(row.billedGiBDays, 1000);
  // Included 20 of 30 days goes through the split analysis: usage 1.5 against the best window (10 days) 2.0.
  near(row.differenceUsd, -0.5);
  assert.equal(row.verdict, "consider-usage");
  assert.equal(row.verdictLabel, "Consider usage-based · best included window 10 days");
  const k0 = byName(rows, "split_k0");
  assert.equal(k0.settingMismatch, true);
});

test("billing undefined or without the bucket => setting-based model and stored-size estimate", () => {
  for (const billing of [undefined, [retainRow("other_logs", "01", 1000, true)]]) {
    const rows = run([bucket("app_logs"), bucket("rwiq_logs", { includedQueryLimitDays: 30 })], scanResult({ app_logs: 500, rwiq_logs: 10 }), { billing });
    const app = byName(rows, "app_logs");
    assert.equal(app.billingModel, "none");
    assert.equal(app.currentModel, "usage");
    assert.equal(app.settingModel, "usage");
    assert.equal(app.settingMismatch, false);
    assert.equal(app.changedOn, null);
    assert.equal(app.billedGiBDays, null);
    assert.equal(app.billedRetainCostUsd, null);
    near(app.differenceUsd, 3);
    assert.equal(app.verdict, "consider-rwiq");
    const rwiq = byName(rows, "rwiq_logs");
    assert.equal(rwiq.currentModel, "rwiq");
    near(rwiq.differenceUsd, -1.9);
    assert.equal(rwiq.verdict, "consider-usage");
  }
});

test("over 35 days billed at RwIQ with setting 0 and few scans => consider-usage from the split analysis", () => {
  const billing = [retainRow("long_logs", "01", 1000, true), retainRow("long_usage", "01", 1000, false)];
  const rows = run([bucket("long_logs", { retentionDays: 90 }), bucket("long_usage", { retentionDays: 90 })],
    scanResult({ long_logs: 0, long_usage: 0 }), { billing });
  const long = byName(rows, "long_logs");
  assert.equal(long.verdict, "consider-usage");
  assert.match(long.verdictLabel, /^Consider usage-based · best included window 10 days$/);
  assert.ok((long.differenceUsd ?? 0) < 0);
  const usage = byName(rows, "long_usage");
  assert.equal(usage.verdict, "keep-usage");
  assert.match(usage.verdictLabel, /^Usage-based preferred/);
});

test("unreported included-query setting is not 'unknown' when billing shows the model", () => {
  const billing = [retainRow("no_k", "01", 1000, true)];
  const rows = run([bucket("no_k", { includedQueryLimitDays: null }), bucket("no_retention", { retentionDays: null })],
    scanResult({ no_k: 50, no_retention: 50 }), { billing: [...billing, retainRow("no_retention", "01", 1000, true)] });
  const noK = byName(rows, "no_k");
  assert.equal(noK.settingModel, "unknown");
  assert.equal(noK.settingMismatch, false);
  assert.equal(noK.verdict, "consider-usage");
  assert.equal(byName(rows, "no_retention").verdict, "unknown");
});

test("sorted by potential saving across consider-rwiq and consider-usage", () => {
  const billing = [
    retainRow("usage_saves_4", "01", 2000, true),
    retainRow("rwiq_saves_3", "01", 1000, false),
    retainRow("usage_saves_1", "01", 500, true),
    retainRow("keep_big", "01", 1000, true),
  ];
  const rows = run([
    bucket("keep_big", { storedGiB: 9999 }),
    bucket("usage_saves_1"),
    bucket("rwiq_saves_3"),
    bucket("usage_saves_4"),
  ], scanResult({ usage_saves_4: 0, rwiq_saves_3: 500, usage_saves_1: 0, keep_big: 500 }), { billing });
  assert.deepEqual(rows.map((row) => [row.bucketName, row.verdict]), [
    ["usage_saves_4", "consider-usage"],
    ["rwiq_saves_3", "consider-rwiq"],
    ["usage_saves_1", "consider-usage"],
    ["keep_big", "keep-rwiq"],
  ]);
});

test("one day with both tiers mid-window => changed on that day, current model is the later tier", () => {
  const billing = [
    retainRow("to_usage", "18", 250, true), retainRow("to_usage", "19", 250, true),
    retainRow("to_usage", "20", 100, true), retainRow("to_usage", "20", 150, false),
    retainRow("to_usage", "21", 250, false), retainRow("to_usage", "22", 250, false),
  ];
  const row = byName(run([bucket("to_usage", { includedQueryLimitDays: 30 })], scanResult({ to_usage: 500 }), { billing }), "to_usage");
  assert.equal(row.billingModel, "changed");
  assert.equal(row.currentModel, "usage");
  assert.equal(row.changedOn, "2026-11-20");
  assert.equal(row.settingMismatch, true);
  near(row.billedGiBDays, 1250);
});

test("change on the last day => current model is the tier the previous day did not have", () => {
  const toRwiq = [retainRow("to_rwiq", "01", 250, false), retainRow("to_rwiq", "02", 100, false), retainRow("to_rwiq", "02", 150, true)];
  const toUsage = [retainRow("to_usage", "01", 250, true), retainRow("to_usage", "02", 100, true), retainRow("to_usage", "02", 150, false)];
  const onlyDay = [retainRow("one_day", "01", 100, true), retainRow("one_day", "01", 100, false)];
  const rows = run([bucket("to_rwiq"), bucket("to_usage"), bucket("one_day")], scanResult({ to_rwiq: 50, to_usage: 50, one_day: 50 }),
    { billing: [...toRwiq, ...toUsage, ...onlyDay] });
  const rwiq = byName(rows, "to_rwiq");
  assert.equal(rwiq.billingModel, "changed");
  assert.equal(rwiq.currentModel, "rwiq");
  assert.equal(rwiq.changedOn, "2026-11-02");
  const usage = byName(rows, "to_usage");
  assert.equal(usage.billingModel, "changed");
  assert.equal(usage.currentModel, "usage");
  assert.equal(usage.changedOn, "2026-11-02");
  const one = byName(rows, "one_day");
  assert.equal(one.billingModel, "changed");
  assert.equal(one.currentModel, "rwiq");
  assert.equal(one.changedOn, "2026-11-01");
});

test("a 90-day bucket with low scan volume favours usage over even the shortest included split", () => {
  const row = byName(run([bucket("cold", { retentionDays: 90 })], scanResult({ cold: 0 })), "cold");
  assert.equal(row.verdict, "keep-usage");
  assert.match(row.verdictLabel, /10 days/);
  near(row.differenceUsd, -2 / 9);
});

test("a tied split preserves the configured window and a missing scan gives no estimate", () => {
  const active = bucket("active", { retentionDays: 90, includedQueryLimitDays: 21 });
  const row = byName(run([active], scanResult({ active: 200 })), "active");
  assert.equal(row.verdictLabel, "Keep 21 included days");
  near(row.differenceUsd, 0);
  const missing = byName(run([active], undefined), "active");
  assert.equal(missing.verdict, "unknown");
  assert.equal(missing.rwiqCostUsd, null);
});
