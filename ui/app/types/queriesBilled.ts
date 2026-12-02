// R7b-2 — the UI's copy of the api/queriesBilled and api/queryTextByKey response shapes
// (api/queriesBilled.function.ts, api/queryTextByKey.function.ts, api/lib/querySources.ts).
// Duplicated because the UI bundle cannot import from api/ (same convention as the other
// files in this folder).

export type QueryAssetType =
  | "Dashboard"
  | "Notebook"
  | "Davis Anomaly Detector"
  | "Workflow"
  | "App"
  | "Query API / Integration";

export type QueryDataType = "Logs" | "Events" | "Traces" | "Metrics" | "Other";

export type QueryTextStatus =
  | "resolved"
  | "probable_variable_match"
  | "no_matching_tile"
  | "inaccessible"
  | "executed_text"
  | "not_applicable";

export interface QueriesBilledRow {
  queryKey: string;
  /** First 200 characters of the masked query text; null when the execution was not found. */
  queryText: string | null;
  queryTextTruncated: boolean;
  /** One execution (query_id) of the row: the key for api/queryTextByKey. */
  textKey: string;
  realQueryStatus: QueryTextStatus;
  realQueryCandidateCount?: number;
  realQueryPreview?: string;
  realQueryPreviewTruncated?: boolean;
  assetType: QueryAssetType;
  /** Canonical document id, "not-attributable:<sourceContext>" or "document-residual:<type>". */
  assetId: string;
  sourceContext: string;
  objectId?: string;
  documentId: string;
  appType: string;
  appContext: string;
  deepLink: string | null;
  unattributed: boolean;
  table: string | null;
  dataType: QueryDataType;
  /** Masked by the API (maskEmail). */
  user: string;
  executions: number;
  billedGiB: number;
  billedCost: number;
  /** True on a row that combines the smaller queries the response limit left out (one per
   * user × asset × data type): no query text and no per-query detail. */
  rolledUp?: boolean;
}

export interface QueriesBilledTotals {
  rows: number;
  billedGiB: number;
  billedCost: number;
}

export interface QueriesBilledResult {
  from: string;
  to: string;
  rows: QueriesBilledRow[];
  /** Every row of the window, including rows the response budget left out. */
  totals: QueriesBilledTotals;
  truncated: boolean;
  truncatedBy: "response" | "grail" | null;
  limit: { maxResultRecords: number; maxResponseBytes: number };
  /** Where the backend spent its time (stage names and milliseconds); measurement only. */
  diagnostics?: { totalMs: number; stagesMs: Record<string, number> };
}

export interface QueryTextCandidate {
  source: "dashboard_tile" | "notebook_section" | "workflow_task" | "anomaly_detector";
  ref: string;
  label: string | null;
  queryText: string;
  variables?: string[];
}

export interface QueryTextByKeyItem {
  textKey: string;
  found: boolean;
  queryText: string | null;
  table: string | null;
  assetType: QueryAssetType | null;
  assetId: string | null;
  objectId?: string;
  realQueryStatus: QueryTextStatus;
  realQueryCandidates: QueryTextCandidate[];
}

export interface QueryTextByKeyResult {
  from: string;
  to: string;
  items: QueryTextByKeyItem[];
}
