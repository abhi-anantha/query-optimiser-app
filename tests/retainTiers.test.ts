import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRetainTrendRows,
  isRwiqEventType,
  oneSnapshotPerBucketTypeHour,
  retainGiBDayOfSnapshots,
  type RetainDailyTrendRow,
} from "../api/lib/retainDaily";
import { buildTypeBucketRows, type TrendByBucketRow } from "../api/lib/typeBucketCost";
import { foldBucketCost } from "../api/overviewBucketCost.function";
import { dataTypeOfEventType, retainRateFor, type TypeRates } from "../api/lib/typeRates";
import { aggregateTraceMetricIngest } from "../api/lib/ingestBillable";

// Retain tiers (2026-11-30): a log bucket split between "Retain with Included Queries" (RWIQ) and
// standard Retain emits one hourly snapshot per tier. Both count, each at its own rate.

const GIB = 1073741824;
const LOGS_RETAIN = "Log Management & Analytics - Retain";
const LOGS_RWIQ = "Log Management & Analytics - Retain with Included Queries";
const EVENTS_RETAIN = "Events - Retain";

// Distinct rates per type, so a row priced at the wrong type or tier shows.
const RATES: TypeRates = {
  ingest: { logs: 0.2, events: 0.2, traces: 0.2, metrics: 0.0000015 },
  query: { logs: 0.0035, events: 0.0035, traces: 0.0035, metrics: 0 },
  retain: { logs: 0.0007, events: 0.0009, traces: 0.0011, metrics: 0.0013 },
  retainRwiq: 0.02,
};

interface Snapshot {
  id: string;
  bucket: string;
  eventType: string;
  timestamp: string;
  bytes: number;
}

const near = (actual: number, expected: number, what = "") =>
  assert.ok(Math.abs(actual - expected) < 1e-9 * Math.max(1, Math.abs(expected)), `${what} expected ${expected}, got ${actual}`);

let nextId = 0;
/** One snapshot per hour of `day` (UTC, YYYY-MM-DD) from `fromHour` to `toHour` inclusive. */
function hourly(bucket: string, eventType: string, day: string, gib: number, fromHour = 0, toHour = 23): Snapshot[] {
  const out: Snapshot[] = [];
  for (let h = fromHour; h <= toHour; h++) {
    out.push({ id: `e${nextId++}`, bucket, eventType, timestamp: `${day}T${String(h).padStart(2, "0")}:05:00.000Z`, bytes: gib * GIB });
  }
  return out;
}

const dayOf = (timestamp: string) => `${timestamp.slice(0, 10)}T00:00:00.000Z`;

/** The records the new DQL returns (LEGACY_RETAIN_TREND_QUERY): dedup per bucket, type and hour,
 * then one record per UTC day, bucket and event type. */
function newTrendRecords(snapshots: Snapshot[]): Record<string, unknown>[] {
  const groups = new Map<string, { day: string; bucket: string; eventType: string; bytes: number[] }>();
  for (const s of oneSnapshotPerBucketTypeHour(snapshots)) {
    const day = dayOf(s.timestamp);
    const key = `${day}|${s.bucket}|${s.eventType}`;
    const g = groups.get(key) ?? { day, bucket: s.bucket, eventType: s.eventType, bytes: [] };
    g.bytes.push(s.bytes);
    groups.set(key, g);
  }
  return [...groups.values()].map((g) => ({
    day: g.day,
    "usage.bucket": g.bucket,
    "event.type": g.eventType,
    storedGiB: retainGiBDayOfSnapshots(g.bytes),
    isRWIQ: isRwiqEventType(g.eventType),
  }));
}

/** Baseline only: the method before 2026-11-30. The latest snapshot per bucket and hour whatever its
 * type, and the whole bucket-day priced at its latest event type (`takeFirst` after `sort desc`). */
function oldTrendRows(snapshots: Snapshot[]): RetainDailyTrendRow[] {
  const byId = new Map<string, Snapshot>();
  for (const s of snapshots) if (!byId.has(s.id)) byId.set(s.id, s);
  const byHour = new Map<string, Snapshot>();
  for (const s of byId.values()) {
    const key = `${s.bucket}|${Math.floor(Date.parse(s.timestamp) / 3_600_000)}`;
    const kept = byHour.get(key);
    if (!kept || Date.parse(kept.timestamp) < Date.parse(s.timestamp)) byHour.set(key, s);
  }
  const days = new Map<string, { day: string; bucket: string; bytes: number[]; latest: Snapshot }>();
  for (const s of byHour.values()) {
    const day = dayOf(s.timestamp);
    const key = `${day}|${s.bucket}`;
    const g = days.get(key) ?? { day, bucket: s.bucket, bytes: [], latest: s };
    g.bytes.push(s.bytes);
    if (Date.parse(g.latest.timestamp) < Date.parse(s.timestamp)) g.latest = s;
    days.set(key, g);
  }
  return [...days.values()].map((g) => {
    const storedGiB = retainGiBDayOfSnapshots(g.bytes);
    const type = g.latest.eventType;
    return {
      day: g.day,
      bucketName: g.bucket,
      storedGiB,
      estimatedCostUsd: storedGiB * retainRateFor(RATES, dataTypeOfEventType(type), isRwiqEventType(type)),
    };
  });
}

const byDayBucket = (rows: RetainDailyTrendRow[]) =>
  [...rows].sort((a, b) => a.day.localeCompare(b.day) || a.bucketName.localeCompare(b.bucketName));

const total = (rows: { estimatedCostUsd: number }[]) => rows.reduce((sum, r) => sum + r.estimatedCostUsd, 0);

// ---- Dedup reference (RETAIN_DEDUP_DQL) ---------------------------------------------------------

test("dedup: a re-delivered snapshot counts once and two snapshots of one type in one hour keep the latest", () => {
  const first: Snapshot = { id: "a", bucket: "b1", eventType: LOGS_RETAIN, timestamp: "2026-11-01T10:05:00.000Z", bytes: 1 };
  const later: Snapshot = { id: "b", bucket: "b1", eventType: LOGS_RETAIN, timestamp: "2026-11-01T10:45:00.000Z", bytes: 2 };
  const kept = oneSnapshotPerBucketTypeHour([first, { ...first }, later]);
  assert.deepEqual(kept.map((s) => s.id), ["b"]);
});

test("dedup: RWIQ and standard snapshots of one bucket in the same hour are both kept", () => {
  const rwiq: Snapshot = { id: "a", bucket: "b1", eventType: LOGS_RWIQ, timestamp: "2026-11-01T10:05:00.000Z", bytes: 1 };
  const standard: Snapshot = { id: "b", bucket: "b1", eventType: LOGS_RETAIN, timestamp: "2026-11-01T10:06:00.000Z", bytes: 2 };
  const kept = oneSnapshotPerBucketTypeHour([rwiq, standard]);
  assert.deepEqual(kept.map((s) => s.id).sort(), ["a", "b"]);
});

// ---- Single-tier buckets: unchanged ------------------------------------------------------------

test("single-tier buckets: the same rows and sums as the old method", () => {
  const snapshots = [
    ...hourly("logs_a", LOGS_RETAIN, "2026-11-01", 100),
    ...hourly("logs_a", LOGS_RETAIN, "2026-11-02", 110),
    ...hourly("rwiq_only", LOGS_RWIQ, "2026-11-01", 40),
    ...hourly("events_a", EVENTS_RETAIN, "2026-11-01", 7, 12, 23),
  ];
  // A duplicate of one hour (later in the hour) and a re-delivered event id.
  snapshots.push({ ...snapshots[3], id: "dup-hour", timestamp: "2026-11-01T03:50:00.000Z", bytes: 105 * GIB });
  snapshots.push({ ...snapshots[0] });

  const next = byDayBucket(buildRetainTrendRows(newTrendRecords(snapshots), RATES));
  const old = byDayBucket(oldTrendRows(snapshots));
  assert.equal(next.length, old.length);
  next.forEach((row, i) => {
    assert.equal(row.day, old[i].day);
    assert.equal(row.bucketName, old[i].bucketName);
    near(row.storedGiB, old[i].storedGiB, `${row.bucketName} GiB-days`);
    near(row.estimatedCostUsd, old[i].estimatedCostUsd, `${row.bucketName} cost`);
  });
  // The RWIQ-only bucket keeps the RWIQ rate; the events bucket its own Events rate (12 hours = half a day).
  near(next.find((r) => r.bucketName === "rwiq_only")!.estimatedCostUsd, 40 * RATES.retainRwiq);
  near(next.find((r) => r.bucketName === "events_a")!.estimatedCostUsd, 3.5 * RATES.retain.events);
});

// ---- Split bucket: both tiers, each at its own rate ---------------------------------------------

test("split bucket: both tiers count, each at its own rate, folded into one row per bucket-day", () => {
  const snapshots = [
    ...hourly("split", LOGS_RWIQ, "2026-11-01", 30),
    ...hourly("split", LOGS_RETAIN, "2026-11-01", 500),
  ];
  const rows = buildRetainTrendRows(newTrendRecords(snapshots), RATES);
  assert.equal(rows.length, 1, "one row per bucket-day (RetainTrendChart takes the max per bucket-day)");
  near(rows[0].storedGiB, 530);
  near(rows[0].estimatedCostUsd, 30 * RATES.retainRwiq + 500 * RATES.retain.logs);

  // The old method dropped one tier per hour (the earlier snapshot) and priced the day at one tier.
  const old = oldTrendRows(snapshots);
  assert.ok(old[0].storedGiB < rows[0].storedGiB);
});

test("tier change within a day (no overlapping hour): each hour priced at its own tier", () => {
  const snapshots = [
    ...hourly("moved", LOGS_RETAIN, "2026-11-01", 240, 0, 11),
    ...hourly("moved", LOGS_RWIQ, "2026-11-01", 240, 12, 23),
  ];
  const [row] = buildRetainTrendRows(newTrendRecords(snapshots), RATES);
  near(row.storedGiB, 240);
  near(row.estimatedCostUsd, 120 * RATES.retain.logs + 120 * RATES.retainRwiq);
  // The old method priced the whole day at the latest tier (RWIQ).
  near(oldTrendRows(snapshots)[0].estimatedCostUsd, 240 * RATES.retainRwiq);
});

const NO_TRACE_METRIC = aggregateTraceMetricIngest([], [], { extendedTraceIngest: false });

test("typeBucketCost: a split bucket-day gives one Retain row per tier, each at its own rate", () => {
  const day = "2026-11-01T00:00:00.000Z";
  const retain = [
    { day, "usage.bucket": "split", dataType: "Logs", gibDays: 30, isRWIQ: true },
    { day, "usage.bucket": "split", dataType: "Logs", gibDays: 500, isRWIQ: false },
    { day, "usage.bucket": "plain", dataType: "Logs", gibDays: 10, isRWIQ: false },
  ];
  const rows = buildTypeBucketRows([], retain, NO_TRACE_METRIC, RATES).filter((r) => r.costType === "Retain");
  const split = rows.filter((r) => r.bucketName === "split");
  assert.equal(split.length, 2);
  near(split.find((r) => r.isRWIQ)!.estimatedCostUsd, 30 * RATES.retainRwiq);
  near(split.find((r) => !r.isRWIQ)!.estimatedCostUsd, 500 * RATES.retain.logs);
  const plain = rows.filter((r) => r.bucketName === "plain");
  assert.equal(plain.length, 1);
  near(plain[0].estimatedCostUsd, 10 * RATES.retain.logs);
});

// ---- Folding sums tier rows ------------------------------------------------------------------

const retainRow = (day: string, bucketName: string, quantity: number, isRWIQ: boolean): TrendByBucketRow => ({
  day,
  bucketName,
  dataType: "Logs",
  costType: "Retain",
  quantity,
  unit: "GiB-day",
  includedQuantity: 0,
  estimatedCostUsd: quantity * (isRWIQ ? RATES.retainRwiq : RATES.retain.logs),
  isRWIQ,
});

test("overviewBucketCost fold: tier rows of one bucket are summed into one row, isRWIQ if any RWIQ volume", () => {
  const d1 = "2026-11-01T00:00:00.000Z";
  const d2 = "2026-11-02T00:00:00.000Z";
  const rows = foldBucketCost(
    [
      retainRow(d1, "split", 30, true),
      retainRow(d1, "split", 500, false),
      retainRow(d2, "split", 31, true),
      retainRow(d2, "split", 510, false),
      retainRow(d1, "plain", 10, false),
      retainRow(d2, "plain", 12, false),
    ],
    new Map()
  );
  assert.equal(rows.length, 2);
  const split = rows.find((r) => r.bucketName === "split")!;
  near(split.retainGiBDays, 30 + 500 + 31 + 510);
  near(split.retainCostUsd, 61 * RATES.retainRwiq + 1010 * RATES.retain.logs);
  near(split.totalCostUsd, split.retainCostUsd);
  assert.equal(split.isRWIQ, true);
  const plain = rows.find((r) => r.bucketName === "plain")!;
  near(plain.retainGiBDays, 22);
  near(plain.retainCostUsd, 22 * RATES.retain.logs);
  assert.equal(plain.isRWIQ, false);
});

test("legacy trend fold: tier records of one bucket-day sum; other bucket-days stay separate and in order", () => {
  const d1 = "2026-11-01T00:00:00.000Z";
  const d2 = "2026-11-02T00:00:00.000Z";
  const rows = buildRetainTrendRows(
    [
      { day: d1, "usage.bucket": "a", "event.type": LOGS_RETAIN, storedGiB: 5, isRWIQ: false },
      { day: d1, "usage.bucket": "split", "event.type": LOGS_RETAIN, storedGiB: 500, isRWIQ: false },
      { day: d1, "usage.bucket": "split", "event.type": LOGS_RWIQ, storedGiB: 30, isRWIQ: true },
      { day: d2, "usage.bucket": "a", "event.type": LOGS_RETAIN, storedGiB: 6, isRWIQ: false },
    ],
    RATES
  );
  assert.deepEqual(
    rows.map((r) => `${r.day.slice(0, 10)} ${r.bucketName}`),
    ["2026-11-01 a", "2026-11-01 split", "2026-11-02 a"]
  );
  near(rows[1].storedGiB, 530);
  near(rows[1].estimatedCostUsd, 500 * RATES.retain.logs + 30 * RATES.retainRwiq);
  near(total(rows), 11 * RATES.retain.logs + 500 * RATES.retain.logs + 30 * RATES.retainRwiq);
});
