/** Framework-independent implementation of §§2–3 and 7 of the Log Licensing advisor spec (kept outside the repo: repo-dev-files/docs/design/log-licensing-advisor-spec.md). */
export interface LicensingRates {
  retain: number;
  query: number;
  retainIncluded: number;
}

export interface LicensingRules {
  minIncludedDays: number;
  maxIncludedDays: number;
  maxRetentionDays: number;
  allowanceMultiplier: number;
}

/** Licensing constraints from the Log Licensing advisor spec, not opportunity heuristics or prices. */
export const LOG_LICENSING_RULES: Readonly<LicensingRules> = Object.freeze({
  minIncludedDays: 10,
  maxIncludedDays: 35,
  maxRetentionDays: 3657,
  allowanceMultiplier: 15,
});

export interface LogBucket {
  bucketName: string;
  table: string;
  retentionDays: number;
  includedQueryLimitDays: number;
}

export function isEligibleLogBucket(bucket: Pick<LogBucket, "bucketName" | "table">): boolean {
  return bucket.table === "logs" && bucket.bucketName.trim().length > 0 &&
    !bucket.bucketName.startsWith("default_") && !bucket.bucketName.startsWith("dt_");
}

function nonnegative(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be finite and non-negative.`);
}

function validateRates(rates: LicensingRates): void {
  nonnegative(rates.retain, "Retain rate");
  nonnegative(rates.query, "Query rate");
  nonnegative(rates.retainIncluded, "Retain with Included Queries rate");
}

function volumeDays(volumeGiB: number, days: number): number {
  nonnegative(volumeGiB, "V");
  nonnegative(days, "Days");
  return volumeGiB * days;
}

function finiteCost(value: number): number {
  if (!Number.isFinite(value)) throw new Error("Cost exceeds the supported numeric range.");
  return value;
}

export function retainAndQueryCost(v: number, n: number, q: number, rates: LicensingRates): number {
  validateRates(rates);
  nonnegative(q, "Query GiB");
  return finiteCost(volumeDays(v, n) * rates.retain + q * rates.query);
}

export function retainIncludedCost(v: number, n: number, rates: LicensingRates): number {
  validateRates(rates);
  return finiteCost(volumeDays(v, n) * rates.retainIncluded);
}

/** null means no query-volume break-even exists when the Query rate is zero.
 * Negative thresholds are preserved: included retention is already cheaper at Q=0.
 */
export function breakEvenQueryGiB(v: number, n: number, rates: LicensingRates): number | null {
  validateRates(rates);
  const retained = volumeDays(v, n);
  return rates.query === 0 ? null : finiteCost(retained * (rates.retainIncluded - rates.retain) / rates.query);
}

/** Current retained GiB is a separate input from the V coefficient in Cost(k). */
export function includedQueryAllowancePerDay(currentRetainedGiB: number, multiplier: number): number {
  nonnegative(currentRetainedGiB, "Current retained GiB");
  nonnegative(multiplier, "Allowance multiplier");
  return finiteCost(currentRetainedGiB * multiplier);
}

export function validSplitPoints(retentionDays: number, rules: LicensingRules): number[] {
  if (!Number.isInteger(rules.minIncludedDays) || rules.minIncludedDays < 1 ||
      !Number.isInteger(rules.maxIncludedDays) || rules.maxIncludedDays < rules.minIncludedDays ||
      !Number.isInteger(rules.maxRetentionDays) || rules.maxRetentionDays < rules.maxIncludedDays) {
    throw new Error("Invalid licensing bounds.");
  }
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > rules.maxRetentionDays) {
    throw new Error(`Retention must be an integer from 1 to ${rules.maxRetentionDays} days.`);
  }
  const points = [0];
  for (let k = rules.minIncludedDays; k <= Math.min(retentionDays, rules.maxIncludedDays); k++) points.push(k);
  return points;
}

export function splitRetentionCost(
  v: number, retentionDays: number, k: number, queryBeyondKGiB: number,
  rates: LicensingRates, rules: LicensingRules,
): number {
  if (!validSplitPoints(retentionDays, rules).includes(k)) throw new Error(`Invalid included-query split: ${k}.`);
  if (k === retentionDays && queryBeyondKGiB !== 0) throw new Error("Query GiB beyond total retention must be zero.");
  return finiteCost(retainIncludedCost(v, k, rates) +
    retainAndQueryCost(v, retentionDays - k, queryBeyondKGiB, rates));
}

export interface BucketUsage {
  bucket: LogBucket;
  /** Literal V coefficient in the Log Licensing advisor spec §2; the provider must establish its period basis. */
  formulaVolumeGiB: number;
  /** Complete cumulative billed-query profile, including k=0, for the same period as V. */
  queryGiBBeyondSplit: Record<string, number>;
}

export interface SplitRecommendation {
  bucketName: string;
  retentionDays: number;
  currentSplitDays: number;
  recommendedSplitDays: number;
  currentCost: number;
  recommendedCost: number;
  savings: number;
  configurationDiffers: boolean;
  breakEvenQueryGiB: number | null;
  candidates: { splitDays: number; cost: number }[];
}

export function optimizeSplit(
  usage: BucketUsage, rates: LicensingRates, rules: LicensingRules,
): SplitRecommendation {
  const { bucket, formulaVolumeGiB: v, queryGiBBeyondSplit: profile } = usage;
  if (!isEligibleLogBucket(bucket)) throw new Error("Bucket is not an eligible custom log bucket.");
  const points = validSplitPoints(bucket.retentionDays, rules);
  if (!points.includes(bucket.includedQueryLimitDays)) throw new Error("Current included-query split is missing or invalid.");
  let previous = Infinity;
  const candidates = points.map((k) => {
    if (!Object.prototype.hasOwnProperty.call(profile, String(k))) throw new Error(`Missing billed-query GiB for split ${k}.`);
    const q = profile[String(k)];
    nonnegative(q, `Query GiB beyond ${k}`);
    if (q > previous) throw new Error("Query GiB must not increase as the split increases.");
    previous = q;
    return { splitDays: k, cost: splitRetentionCost(v, bucket.retentionDays, k, q, rates, rules) };
  });
  const current = candidates.find((item) => item.splitDays === bucket.includedQueryLimitDays)!;
  // Keep current configuration on an exact tie; otherwise the first (smallest) minimum wins.
  const best = candidates.reduce((best, candidate) => candidate.cost < best.cost ? candidate : best, current);
  return {
    bucketName: bucket.bucketName,
    retentionDays: bucket.retentionDays,
    currentSplitDays: current.splitDays,
    recommendedSplitDays: best.splitDays,
    currentCost: current.cost,
    recommendedCost: best.cost,
    savings: current.cost - best.cost,
    configurationDiffers: current.splitDays !== best.splitDays,
    breakEvenQueryGiB: breakEvenQueryGiB(v, bucket.retentionDays, rates),
    candidates,
  };
}
