// R3b — Retain method (user decision 2026-10-27; replaces the locked "takeFirst per day per
// bucket" rule). Shared by every function that prices Retain, so the method lives in one place.
//
// - Retain billing events are hourly snapshots of the volume stored in a bucket (not deltas).
// - Per bucket per UTC day: GiB-day = the SUM of that day's hourly snapshots INSIDE the window
//   [from, to) / 24 (GiB-hours / 24). This is the quantity DPS bills: validated live
//   (test tenant, 12–26 Oct, against r0/probe/runs/run2.json), Logs, Events and Traces Retain
//   match DPS exactly. Never a raw sum without /24 (24x the bill); no longer the latest
//   snapshot; not the mean either (orchestrator decision 2026-10-27, applying the user's rule
//   "a sum ... equivalent to the overall cost for the duration selected").
// - Only the hours that exist and fall in the window count: a bucket created or emptied mid-day
//   bills the hours it held data, and a window that starts at noon bills only the in-window
//   hours of its first and last day (the runDql timeframe bounds the fetch). So a day with one
//   snapshot is 1/24 of that snapshot, and a rolling 14-day window bills 14 days, not 15.
// - `dedup event.id` first, so a re-delivered snapshot is counted once.
// - Then one snapshot per bucket, Retain event type and UTC hour (R3 speed check, 2026-10-27;
//   event type added to the key 2026-11-30): if two snapshots of the SAME event type ever land
//   in the same UTC hour for the same bucket, only the latest counts, so that hour is not billed
//   twice. The event type is part of the key because a log bucket split between "Retain with
//   Included Queries" (RWIQ, its first days) and standard Retain (beyond them) emits one
//   snapshot per tier per hour: each is a different part of the stored volume, so both count.
//   (The earlier key {bucket, hour} kept only the latest of the two and dropped one tier.)
//   A bucket with one Retain event type per hour keeps exactly the snapshots it kept before.
// - Tier (RWIQ branching, unchanged and mandatory): every consumer summarizes per Retain event
//   type (`by:{…, event.type}`), then derives isRWIQ = the event type contains "Retain with
//   Included Queries" and prices each row at its own rate (RWIQ → the RWIQ rate, otherwise the
//   type's standard rate). No row's tier is sampled (`takeFirst`) any more, so a bucket-day
//   split between tiers is two rows, each priced at its own tier. A bucket-day with one event
//   type is one row, exactly as before. Where a consumer exposes one row per bucket-day, the
//   tier rows are folded by SUMMING (GiB-days and cost).
// - Traces retain billed_bytes is already net of the 10 included days (R0-b); a sum of net
//   snapshots is net, so no adjustment is applied.
// - Across buckets (daily trend) and across days (window total) the values are SUMMED, so the
//   daily values add up to the window total.

import { toNumber, toStr } from "./dql";
import { dataTypeOfEventType, retainRateFor, type TypeRates } from "./typeRates";
import { utcDayOf } from "./ingestBillable";

const GIB = 1073741824;

/** DQL summarize field: the group's billed byte-days (in-window hourly snapshots summed / 24). */
export const RETAIN_BYTE_DAYS_DQL = "billedByteDays = sum(toDouble(billed_bytes)) / 24.0";

/** DQL steps placed before the summarize: one snapshot per billing event, then one snapshot
 * per bucket, Retain event type (tier) and UTC hour (the latest of that hour). The summarize
 * after it must group by `event.type` too (see the header). */
export const RETAIN_DEDUP_DQL = `dedup event.id
| fieldsAdd retainHour = bin(timestamp, 1h)
| dedup {usage.bucket, event.type, retainHour}, sort:{timestamp desc}`;

/** A Retain billing event type containing this text is the RWIQ tier. */
const RWIQ_EVENT_TYPE_TEXT = "Retain with Included Queries";

/** DQL field (for `fieldsAdd`, after a summarize grouped by `event.type`): the row's tier. */
export const RETAIN_IS_RWIQ_DQL = `isRWIQ = contains(event.type, "${RWIQ_EVENT_TYPE_TEXT}")`;

/** Reference of RETAIN_DEDUP_DQL (unit-tested): one snapshot per event id, then the latest
 * snapshot per bucket, event type and UTC hour. Order of the result is not significant. */
export function oneSnapshotPerBucketTypeHour<
  T extends { id: string; bucket: string; eventType: string; timestamp: string },
>(snapshots: T[]): T[] {
  const byId = new Map<string, T>();
  for (const s of snapshots) if (!byId.has(s.id)) byId.set(s.id, s);
  const byHour = new Map<string, T>();
  for (const s of byId.values()) {
    const t = Date.parse(s.timestamp);
    const key = `${s.bucket}\u0000${s.eventType}\u0000${Math.floor(t / 3_600_000)}`;
    const kept = byHour.get(key);
    if (!kept || Date.parse(kept.timestamp) < t) byHour.set(key, s);
  }
  return [...byHour.values()];
}

/** True when a Retain billing event type is the RWIQ tier (same test as the DQL `contains`). */
export function isRwiqEventType(eventType: string): boolean {
  return eventType.includes(RWIQ_EVENT_TYPE_TEXT);
}

/** Reference of the DQL rule (unit-tested): GiB-day of one bucket-day from its in-window hourly
 * snapshots in bytes = their sum / 24. Missing (null) snapshots add nothing; none at all is 0. */
export function retainGiBDayOfSnapshots(snapshotBytes: (number | null | undefined)[]): number {
  const present = snapshotBytes.filter((b): b is number => typeof b === "number" && Number.isFinite(b));
  return present.reduce((sum, b) => sum + b, 0) / 24 / GIB;
}

/** Legacy Overview Retain trend (overviewRetainDailyTrend): one row per UTC day, bucket and
 * Retain event type (tier). buildRetainTrendRows prices each row and folds a bucket-day's tier
 * rows into one row. */
export const LEGACY_RETAIN_TREND_QUERY = `fetch dt.system.events
| filter event.kind == "BILLING_USAGE_EVENT" and matchesValue(event.type, "*Retain*")
| ${RETAIN_DEDUP_DQL}
| fieldsAdd day = bin(timestamp, 1d)
| summarize {${RETAIN_BYTE_DAYS_DQL}}, by:{day, usage.bucket, event.type}
| fieldsAdd storedGiB = billedByteDays / 1073741824.0, ${RETAIN_IS_RWIQ_DQL}
| fields day, usage.bucket, event.type, storedGiB, isRWIQ
| sort day asc, usage.bucket asc`;

export interface RetainDailyTrendRow {
  /** UTC day start, ISO 8601. */
  day: string;
  bucketName: string;
  /** GiB-day of the bucket-day (in-window hourly snapshots summed / 24), every tier summed. */
  storedGiB: number;
  /** Sum of the bucket-day's tiers, each priced at its own rate. */
  estimatedCostUsd: number;
}

/** Pure: prices the legacy trend records (one per day, bucket and Retain event type) at their
 * own tier (RWIQ first, else the event type's Retain rate), then folds them into ONE row per
 * UTC day per bucket by summing GiB-days and cost. The chart (RetainTrendChart) takes the max
 * per (day, bucket), so it must never receive two rows for one bucket-day. */
export function buildRetainTrendRows(
  records: Record<string, unknown>[],
  rates: TypeRates
): RetainDailyTrendRow[] {
  const byBucketDay = new Map<string, RetainDailyTrendRow>();
  for (const record of records) {
    const day = utcDayOf(toStr(record["day"]));
    if (!day) continue;
    const eventType = toStr(record["event.type"]);
    const isRWIQ = record["isRWIQ"] === true || record["isRWIQ"] === "true" || isRwiqEventType(eventType);
    const storedGiB = toNumber(record["storedGiB"]);
    const estimatedCostUsd = storedGiB * retainRateFor(rates, dataTypeOfEventType(eventType), isRWIQ);
    const bucketName = toStr(record["usage.bucket"]);
    const key = `${day}\u0000${bucketName}`;
    const row = byBucketDay.get(key);
    if (row) {
      row.storedGiB += storedGiB;
      row.estimatedCostUsd += estimatedCostUsd;
    } else {
      byBucketDay.set(key, { day, bucketName, storedGiB, estimatedCostUsd });
    }
  }
  return [...byBucketDay.values()];
}
