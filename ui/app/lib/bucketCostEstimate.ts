import { retainAndQueryCost, retainIncludedCost, type LicensingRates } from "./logLicensing";
import { type StoredBucket } from "./bucketStorage";

/** Constant-current-stock scenario, not historical billed usage. */
export function estimateBucketCosts(bucket: StoredBucket, scannedGiB: number | null, days: number, rates: LicensingRates | null) {
  const ready = rates !== null && Number.isFinite(days) && days > 0;
  const retainCost = ready && bucket.storedGiB !== null ? retainAndQueryCost(bucket.storedGiB, days, 0, rates) : null;
  const queryCost = ready && scannedGiB !== null ? retainAndQueryCost(0, 0, scannedGiB, rates) : null;
  const rwiqCost = ready && bucket.storedGiB !== null ? retainIncludedCost(bucket.storedGiB, days, rates) : null;
  return { retainCost, queryCost, totalCost: retainCost !== null && queryCost !== null ? retainCost + queryCost : null, rwiqCost };
}
