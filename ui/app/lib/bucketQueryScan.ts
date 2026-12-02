export interface BucketScanRow {
  bucketName: string;
  table: string;
  queryScannedGiB: number | null;
  records: number | null;
}
export interface BucketScanResult {
  period: { from: string; to: string };
  rows: BucketScanRow[];
}

export function findBucketScan(bucket: { bucketName: string; table: string }, result: BucketScanResult | undefined) {
  const row = result?.rows.find((item) => item.bucketName === bucket.bucketName && item.table === bucket.table);
  if (row) return { value: row.queryScannedGiB, missingLabel: "Scan data incomplete" };
  const unassigned = result?.rows.some((item) => item.table === bucket.table && !item.bucketName && (item.records ?? 0) > 0);
  return { value: null, missingLabel: unassigned ? "Bucket attribution missing" : "No recorded scans" };
}
