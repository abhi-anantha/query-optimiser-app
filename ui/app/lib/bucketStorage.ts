import { isEligibleLogBucket, LOG_LICENSING_RULES } from "./logLicensing";

export interface StoredBucket {
  bucketName: string;
  table: string;
  retentionDays: number | null;
  includedQueryLimitDays: number | null;
  storedGiB: number | null;
}
export interface BucketStorageSnapshot { fetchedAt: string; buckets: StoredBucket[] }

/** Classifies bucket eligibility using the documented RWIQ rules. */
export function bucketRwiqEligibility(bucket: StoredBucket): string {
  if (bucket.bucketName.startsWith("default_") || bucket.bucketName.startsWith("dt_")) {
    return "Ineligible — default or built-in bucket";
  }
  if (!isEligibleLogBucket(bucket)) return "Ineligible — not a custom log bucket";
  const n = bucket.retentionDays;
  if (n === null || !Number.isInteger(n) || n < 1 || n > LOG_LICENSING_RULES.maxRetentionDays) {
    return "Unknown — retention configuration missing or invalid";
  }
  if (n < LOG_LICENSING_RULES.minIncludedDays) return "Ineligible — retention below 10 days";
  const k = bucket.includedQueryLimitDays;
  if (k === null || !Number.isInteger(k) || (k !== 0 && (k < LOG_LICENSING_RULES.minIncludedDays || k > Math.min(n, LOG_LICENSING_RULES.maxIncludedDays)))) {
    return "Unknown — included-query configuration missing or invalid";
  }
  if (k > 0) return `Eligible — RWIQ enabled for ${k} days`;
  return n > LOG_LICENSING_RULES.maxIncludedDays
    ? "Eligible — 10–35 day included window; standard retention beyond it"
    : "Eligible — RWIQ not enabled";
}

export function formatStoredGiB(value: number | null): string {
  if (value === null) return "Size not reported";
  if (value > 0 && value < 0.01) return "<0.01";
  return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
}
