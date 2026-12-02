// Mirrors the return shapes of the Phase 1 Overview App Functions (api/overview*.function.ts).
// Kept as plain local types rather than importing from api/ — the UI bundle and the App
// Function sandbox are different runtimes/tsconfigs and shouldn't share a module graph.

export interface IngestQueryByDataTypeRow {
  dataType: string;
  costType: string;
  totalBilledGiB: number;
  estimatedCostUsd: number;
  count: number;
}

export interface RetainByDataTypeRow {
  dataType: string;
  totalBilledGiB: number;
  estimatedCostUsd: number;
  dayCount: number;
}

export interface CostByBucketRow {
  bucketName: string;
  costType: string;
  totalBilledGiB: number;
  estimatedCostUsd: number;
  count: number;
  tableType: string | null;
  retentionDays: number | null;
}

export interface CostByUserRow {
  userEmail: string;
  totalBilledGiB: number;
  execCount: number;
  estimatedCostUsd: number;
}

export interface ScanVolumeByTableRow {
  table: string;
  execCount: number;
  totalScannedOnDemandBytes: number;
}

export interface RetainDailyTrendRow {
  day: string;
  bucketName: string;
  storedGiB: number;
  estimatedCostUsd: number;
}

// Phase 9, Step 6: mirrors api/overviewIngestDailyTrend.function.ts.
export interface IngestDailyTrendRow {
  day: string;
  bucketName: string;
  ingestedGiB: number;
  estimatedCostUsd: number;
}

// R5: mirrors api/lib/typeBucketCost.ts (TrendByBucketRow) and the R3 functions
// overviewTrendByBucket / overviewBucketCost. Data type is the billing price type.
export type BillingDataType = "Logs" | "Events" | "Traces" | "Metrics" | "Other";

export interface TrendByBucketRow {
  /** UTC day start, ISO 8601. */
  day: string;
  bucketName: string;
  dataType: BillingDataType;
  costType: "Ingest & Process" | "Retain" | "Query";
  quantity: number;
  unit: "GiB" | "GiB-day" | "data points";
  includedQuantity: number;
  estimatedCostUsd: number;
  isRWIQ: boolean;
}

export interface TrendByBucketResponse {
  rows: TrendByBucketRow[];
  extendedTraceIngest: boolean;
}

export interface BucketCostRow {
  bucketName: string;
  dataType: BillingDataType;
  tableType: string | null;
  retentionDays: number | null;
  isUnknownBucket: boolean;
  ingestQuantity: number;
  ingestUnit: "GiB" | "data points";
  ingestIncludedQuantity: number;
  ingestCostUsd: number;
  retainGiBDays: number;
  retainCostUsd: number;
  isRWIQ: boolean;
  totalCostUsd: number;
}

export interface BucketCostResponse {
  rows: BucketCostRow[];
  extendedTraceIngest: boolean;
}

// Mirrors api/overviewQueryDailyTrend.function.ts: Query cost per UTC day, data type and app.
export interface QueryDailyTrendRow {
  /** UTC day start, ISO 8601. */
  day: string;
  /** The Attribution row (Dashboard, Notebook, API, an app, ...). */
  attribution: string;
  dataType: BillingDataType;
  billedGiB: number;
  costUsd: number;
  queries: number;
}
