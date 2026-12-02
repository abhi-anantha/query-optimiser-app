/** Per-bucket comparison of usage-based billing (Retain + Query) with Retain with Included Queries (RwIQ). Framework-free. */
import { LOG_LICENSING_RULES, retainAndQueryCost, retainIncludedCost, splitRetentionCost, validSplitPoints, type LicensingRates } from "./logLicensing";
import { bucketRwiqEligibility, type StoredBucket } from "./bucketStorage";
import { estimateBucketCosts } from "./bucketCostEstimate";
import { findBucketScan, type BucketScanResult } from "./bucketQueryScan";
import type { ResolvedRateCard } from "../types/rateCard";
import type { TrendByBucketRow } from "../types/overview";

export type FitVerdict =
  | "consider-rwiq" | "keep-usage" | "keep-rwiq" | "consider-usage"
  | "route-out-of-default" | "not-eligible" | "unknown";

/** How a bucket's Retain was billed in the timeframe: "split" = both tiers on two or more of the same days,
 * "changed" = both tiers on at most one same day (that day is the day the model changed; hours are priced per tier). */
export type BillingModel = "none" | "rwiq" | "usage" | "split" | "changed";

export interface BilledRetain {
  rwiqGiBDays: number;
  standardGiBDays: number;
  rwiqCostUsd: number;
  standardCostUsd: number;
  /** Sorted UTC days (YYYY-MM-DD) with RwIQ-billed Retain. */
  rwiqDays: string[];
  /** Sorted UTC days (YYYY-MM-DD) with standard-billed Retain. */
  standardDays: string[];
  /** Latest day (YYYY-MM-DD) with billed Retain on either tier. */
  lastDay: string;
}

export interface LicensingFitRow {
  bucketName: string;
  retentionDays: number | null;
  storedGiB: number | null;
  /** null = no data / scan failed. */
  scannedGiB: number | null;
  /** scannedGiB / storedGiB over the selected period; null if either is missing or storedGiB <= 0. */
  scanToStoredRatio: number | null;
  /** Effective model the verdict uses: billing now ("split" counts as rwiq, "changed" as its latest tier), else the setting. */
  currentModel: "usage" | "rwiq" | "unknown";
  /** From billed Retain rows; "none" when there are none or billing data was not passed. */
  billingModel: BillingModel;
  /** includedQueryLimitDays > 0 => rwiq, === 0 => usage, null => unknown. */
  settingModel: "usage" | "rwiq" | "unknown";
  /** Billing model now differs from the setting model (both known; "split" counts as rwiq). */
  settingMismatch: boolean;
  /** For billingModel "changed": first day (YYYY-MM-DD) of the latest tier; otherwise null. */
  changedOn: string | null;
  /** Billed Retain cost over both tiers in the timeframe; null without billed Retain. */
  billedRetainCostUsd: number | null;
  /** Billed Retain GiB-days over both tiers; null without billed Retain. */
  billedGiBDays: number | null;
  includedQueryLimitDays: number | null;
  /** Retain + Query for the period: billed GiB-days when available, otherwise estimateBucketCosts (stored GiB held constant). */
  usageCostUsd: number | null;
  /** RwIQ cost for the period on the same volume basis as usageCostUsd: the whole bucket, or the best included-query window when retention is over 35 days or split. */
  rwiqCostUsd: number | null;
  /** usageCostUsd - rwiqCostUsd; > 0 means RwIQ would be cheaper. null when not meaningful for the verdict or inputs are missing. */
  differenceUsd: number | null;
  verdict: FitVerdict;
  verdictLabel: string;
}

/** default_logs holding at least this share of all listed log storage should be routed to purpose buckets. */
export const DEFAULT_LOGS_SHARE_THRESHOLD = 0.2;

const DEFAULT_LOGS = "default_logs";
const EXCLUDED_BUCKET = "default_database_monitoring";

export interface LicensingFitInput {
  buckets: StoredBucket[];
  scans: BucketScanResult | undefined;
  scansUnavailable: boolean;
  /** Only read when scansUnavailable: true => the scan call is still loading, otherwise it failed. */
  scansLoading?: boolean;
  rates: LicensingRates | null;
  days: number;
  /** overviewTrendByBucket rows; undefined while loading or failed => current model from the bucket setting only. */
  billing?: TrendByBucketRow[] | undefined;
}

// ---- Shared by the Classic "Log bucket storage and RWIQ eligibility" table and the Bucket licensing sub-tab ----

/** Log buckets both views list (database monitoring is not a log bucket you can license). */
export const isListedLogBucket = (bucket: { table: string; bucketName: string }): boolean =>
  bucket.table === "logs" && bucket.bucketName !== EXCLUDED_BUCKET;

/** The rate card's effective rates as the licensing helpers take them; null until the card is loaded. */
export function licensingRatesFrom(effective: ResolvedRateCard["effectiveRates"] | undefined): LicensingRates | null {
  return effective
    ? { retain: effective.retainStandardRatePerGibDay, query: effective.queryRatePerGib, retainIncluded: effective.retainRwiqRatePerGibDay }
    : null;
}

export type ScanStatus = "ok" | "loading" | "failed";

/** A bucket's scanned GiB with the reason it is missing: no scan record, incomplete, loading or failed. */
export function bucketScanFor(
  bucket: { bucketName: string; table: string }, scans: BucketScanResult | undefined, status: ScanStatus,
): { value: number | null; label: string } {
  if (status === "loading") return { value: null, label: "Loading scans…" };
  if (status === "failed") return { value: null, label: "Scan query failed" };
  const scan = findBucketScan(bucket, scans);
  return { value: scan.value, label: scan.missingLabel };
}

/** Estimated usage-based cost minus RwIQ cost; positive means RwIQ would be cheaper. */
export const estimatedDifferenceUsd = (totalCost: number | null, rwiqCost: number | null): number | null =>
  totalCost !== null && rwiqCost !== null ? totalCost - rwiqCost : null;

/** Billed log Retain per bucket, summed over every row (a bucket-day can have one row per tier). */
export function billedRetainByBucket(rows: readonly TrendByBucketRow[]): Map<string, BilledRetain> {
  const acc = new Map<string, { rwiqGiBDays: number; standardGiBDays: number; rwiqCostUsd: number; standardCostUsd: number;
    rwiqDays: Set<string>; standardDays: Set<string> }>();
  for (const row of rows) {
    if (row.costType !== "Retain" || row.dataType !== "Logs" || !(row.quantity > 0)) continue;
    let entry = acc.get(row.bucketName);
    if (!entry) {
      entry = { rwiqGiBDays: 0, standardGiBDays: 0, rwiqCostUsd: 0, standardCostUsd: 0, rwiqDays: new Set(), standardDays: new Set() };
      acc.set(row.bucketName, entry);
    }
    const day = row.day.slice(0, 10);
    const cost = Number.isFinite(row.estimatedCostUsd) ? row.estimatedCostUsd : 0;
    if (row.isRWIQ) {
      entry.rwiqGiBDays += row.quantity;
      entry.rwiqCostUsd += cost;
      entry.rwiqDays.add(day);
    } else {
      entry.standardGiBDays += row.quantity;
      entry.standardCostUsd += cost;
      entry.standardDays.add(day);
    }
  }
  const result = new Map<string, BilledRetain>();
  for (const [bucketName, entry] of acc) {
    const rwiqDays = [...entry.rwiqDays].sort();
    const standardDays = [...entry.standardDays].sort();
    const lastRwiq = rwiqDays[rwiqDays.length - 1] ?? "";
    const lastStandard = standardDays[standardDays.length - 1] ?? "";
    result.set(bucketName, {
      rwiqGiBDays: entry.rwiqGiBDays,
      standardGiBDays: entry.standardGiBDays,
      rwiqCostUsd: entry.rwiqCostUsd,
      standardCostUsd: entry.standardCostUsd,
      rwiqDays,
      standardDays,
      lastDay: lastRwiq > lastStandard ? lastRwiq : lastStandard,
    });
  }
  return result;
}

/** Billing model of one bucket; for "changed", the current tier and the day it started (the single day with both
 * tiers when there is one). */
export function billingModelOf(billed: BilledRetain | undefined): {
  model: BillingModel; modelNow: "usage" | "rwiq" | null; changedOn: string | null;
} {
  if (!billed || (billed.rwiqDays.length === 0 && billed.standardDays.length === 0)) {
    return { model: "none", modelNow: null, changedOn: null };
  }
  if (billed.standardDays.length === 0) return { model: "rwiq", modelNow: "rwiq", changedOn: null };
  if (billed.rwiqDays.length === 0) return { model: "usage", modelNow: "usage", changedOn: null };
  const standard = new Set(billed.standardDays);
  const rwiq = new Set(billed.rwiqDays);
  const overlap = billed.rwiqDays.filter((day) => standard.has(day));
  // A real split bucket has both tiers every day; a single day with both is the day the model changed.
  if (overlap.length >= 2) return { model: "split", modelNow: "rwiq", changedOn: null };
  const changeDay = overlap[0];
  const { lastDay } = billed;
  let nowRwiq: boolean;
  if (lastDay === changeDay) {
    // Changed on the final day: the current tier is the one the previous billed day did not have.
    const previous = [...new Set([...billed.rwiqDays, ...billed.standardDays])].sort().filter((day) => day < lastDay).pop();
    nowRwiq = previous === undefined || !rwiq.has(previous);
  } else {
    nowRwiq = rwiq.has(lastDay);
  }
  if (changeDay !== undefined) return { model: "changed", modelNow: nowRwiq ? "rwiq" : "usage", changedOn: changeDay };
  const [nowDays, otherDays] = nowRwiq ? [billed.rwiqDays, billed.standardDays] : [billed.standardDays, billed.rwiqDays];
  // First day of the latest run of the current tier (after the other tier's last day).
  const otherLast = otherDays[otherDays.length - 1];
  const changedOn = nowDays.find((day) => day > otherLast) ?? nowDays[0];
  return { model: "changed", modelNow: nowRwiq ? "rwiq" : "usage", changedOn };
}

function currentModelOf(k: number | null): LicensingFitRow["currentModel"] {
  if (k === null) return "unknown";
  return k > 0 ? "rwiq" : "usage";
}

function ineligibleLabel(eligibility: string): string {
  const reason = eligibility.split("—").slice(1).join("—").trim();
  return reason ? `Not eligible: ${reason.charAt(0).toLowerCase()}${reason.slice(1)}` : "Not eligible";
}

/** Nulls sort last; otherwise descending. */
function compareDescNullsLast(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
}

/** Potential saving from following the suggestion; null for verdicts that suggest no change. */
function potentialSaving(row: LicensingFitRow): number | null {
  if (row.differenceUsd === null) return null;
  if (row.verdict === "consider-rwiq") return row.differenceUsd;
  if (row.verdict === "consider-usage") return -row.differenceUsd;
  return null;
}

export function licensingFitRows(input: LicensingFitInput): LicensingFitRow[] {
  const { scans, scansUnavailable, scansLoading, rates, days } = input;
  const scanStatus: ScanStatus = !scansUnavailable ? "ok" : scansLoading ? "loading" : "failed";
  const buckets = input.buckets.filter(isListedLogBucket);
  const totalStoredGiB = buckets.reduce((sum, bucket) => sum + (bucket.storedGiB ?? 0), 0);
  const billedByBucket = input.billing ? billedRetainByBucket(input.billing) : new Map<string, BilledRetain>();

  const rows = buckets.map((bucket): LicensingFitRow => {
    const scan = bucketScanFor(bucket, scans, scanStatus);
    const scannedGiB = scan.value;
    const { storedGiB, retentionDays, includedQueryLimitDays: k } = bucket;

    const billed = billedByBucket.get(bucket.bucketName);
    const billing = billingModelOf(billed);
    const billedGiBDays = billed ? billed.rwiqGiBDays + billed.standardGiBDays : null;
    const settingModel = currentModelOf(k);
    const currentModel = billing.modelNow ?? settingModel;
    const settingMismatch = billing.modelNow !== null && settingModel !== "unknown" && billing.modelNow !== settingModel;

    // Volume basis: billed GiB-days when available, otherwise the current stored size held constant.
    let totalCost: number | null;
    let rwiqCost: number | null;
    if (billedGiBDays !== null && billedGiBDays > 0) {
      totalCost = rates !== null && scannedGiB !== null ? retainAndQueryCost(billedGiBDays, 1, scannedGiB, rates) : null;
      rwiqCost = rates !== null ? retainIncludedCost(billedGiBDays, 1, rates) : null;
    } else {
      ({ totalCost, rwiqCost } = estimateBucketCosts(bucket, scannedGiB, days, rates));
    }
    const rawDifference = estimatedDifferenceUsd(totalCost, rwiqCost);
    const base = {
      bucketName: bucket.bucketName,
      retentionDays,
      storedGiB,
      scannedGiB,
      scanToStoredRatio: scannedGiB !== null && storedGiB !== null && storedGiB > 0 ? scannedGiB / storedGiB : null,
      currentModel,
      billingModel: billing.model,
      settingModel,
      settingMismatch,
      changedOn: billing.changedOn,
      billedRetainCostUsd: billed ? billed.rwiqCostUsd + billed.standardCostUsd : null,
      billedGiBDays,
      includedQueryLimitDays: k,
      usageCostUsd: totalCost,
      rwiqCostUsd: rwiqCost,
    };
    const verdict = (v: FitVerdict, verdictLabel: string, differenceUsd: number | null): LicensingFitRow =>
      ({ ...base, differenceUsd, verdict: v, verdictLabel });

    if (bucket.bucketName === DEFAULT_LOGS && totalStoredGiB > 0 && storedGiB !== null &&
        storedGiB / totalStoredGiB >= DEFAULT_LOGS_SHARE_THRESHOLD) {
      return verdict("route-out-of-default", "Route to purpose buckets", null);
    }
    const eligibility = bucketRwiqEligibility(bucket);
    if (eligibility.startsWith("Ineligible")) return verdict("not-eligible", ineligibleLabel(eligibility), null);
    if (eligibility.startsWith("Unknown")) {
      // A missing or invalid included-query setting does not matter when billing shows the model.
      const settingOnly = eligibility.includes("included-query") && billing.modelNow !== null;
      if (!settingOnly) return verdict("unknown", "Configuration not reported", rawDifference);
    }
    // Retention is a valid integer from here on.
    const n = retentionDays ?? 0;
    const included = k !== null && k > 0 ? k : 0;
    // Currently on RwIQ: by billing when it is known, else by the setting.
    const onRwiq = currentModel === "rwiq";
    if (n > LOG_LICENSING_RULES.maxIncludedDays || (included > 0 && included < n)) {
      // Same volume basis as usageCostUsd: billed GiB-days when available, else stored GiB held constant.
      const volumeGiBDays = billedGiBDays !== null && billedGiBDays > 0 ? billedGiBDays
        : storedGiB !== null ? storedGiB * days : null;
      if (volumeGiBDays === null || scannedGiB === null || !rates || totalCost === null) {
        const reason = rates === null ? "Rates unavailable" : scannedGiB === null ? scan.label
          : volumeGiBDays === null ? "Size not reported" : "Estimate unavailable";
        return { ...verdict("unknown", reason, null), rwiqCostUsd: null };
      }
      // No scan-age histogram is available. Apply the uniform-age scenario to bytes and scans.
      const candidates = validSplitPoints(n, LOG_LICENSING_RULES).filter(k => k > 0).map(k => ({
        days: k,
        cost: splitRetentionCost(volumeGiBDays / n, n, k, scannedGiB * ((n - k) / n), rates, LOG_LICENSING_RULES),
      }));
      const tolerance = 1e-10 * Math.max(1, totalCost);
      const best = candidates.reduce((best, candidate) => {
        if (candidate.cost < best.cost - tolerance) return candidate;
        return Math.abs(candidate.cost - best.cost) <= tolerance && candidate.days === included ? candidate : best;
      });
      const delta = totalCost - best.cost;
      const difference = Math.abs(delta) <= tolerance ? 0 : delta;
      const useIncluded = difference > 0 || (difference === 0 && onRwiq);
      const choice = useIncluded
        ? verdict(best.days === included ? "keep-rwiq" : "consider-rwiq",
            `${best.days === included ? "Keep" : "Consider"} ${best.days} included days`, difference)
        : verdict(onRwiq ? "consider-usage" : "keep-usage",
            `${onRwiq ? "Consider usage-based" : "Usage-based preferred"} · best included window ${best.days} days`, difference);
      return { ...choice, rwiqCostUsd: best.cost };
    }
    if (onRwiq) {
      return rawDifference !== null && rawDifference < 0
        ? verdict("consider-usage", "Consider usage-based", rawDifference)
        : verdict("keep-rwiq", "Keep RwIQ", rawDifference);
    }
    if (rawDifference === null) {
      // Say which input is missing: the rates, the scan (with Classic's reason), or the stored size.
      const reason = rates === null ? "Rates unavailable"
        : scannedGiB === null ? scan.label
        : storedGiB === null ? "Size not reported"
        : "Estimate unavailable";
      return verdict("unknown", reason, null);
    }
    return rawDifference > 0
      ? verdict("consider-rwiq", "Consider RwIQ", rawDifference)
      : verdict("keep-usage", "Keep usage-based", rawDifference);
  });

  return rows.sort((a, b) =>
    compareDescNullsLast(potentialSaving(a), potentialSaving(b)) ||
    compareDescNullsLast(a.storedGiB, b.storedGiB) ||
    a.bucketName.localeCompare(b.bucketName));
}
