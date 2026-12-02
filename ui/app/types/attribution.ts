// Mirrors the return shape of api/attributionNullContextBreakdown.function.ts. Kept as
// a plain local type rather than importing from api/ — the UI bundle and the App
// Function sandbox are different runtimes/tsconfigs (same convention as inventory.ts
// and overview.ts).

export type AttributionSourceKind = "service" | "user" | "unattributed";

// Real bug fix: renamed from `internalServiceContext` — the resolved value is no
// longer always a service context; it now falls back to a real `user.email` (a
// standard field on every tenant's query_executions data, not tenant-specific) when no
// service context is set, and only falls back further to a generic "(unattributed)"
// label if neither a service context nor a user is available. `sourceKind` tells the
// UI which real case applies, so it can render a real user differently from a real
// automation/service source without guessing from the string's shape.
export interface NullContextBreakdownRow {
  resolvedSource: string;
  sourceKind: AttributionSourceKind;
  count: number;
  totalScannedOnDemandBytes: number;
  // Phase 9, Step 11: added for the "Cost by Automation Source" rebuild.
  estimatedCostUsd: number;
  sampleSource: string | null;
  // Real feature fix: `client.source` (sampleSource above) is genuinely null for
  // executions that reach Grail via a direct Query Execution API call — there's no
  // real value to recover there. `query_pool` is a DIFFERENT, standard, always-
  // populated field (a small platform-wide enum — API/DASHBOARDS/AUTOMATION/
  // ALERTING/OPERATIONAL/APPLICATION/INTERNAL_APPLICATION/OTHER, confirmed live with
  // zero nulls) that tells you HOW the query reached Grail even when sampleSource
  // can't.
  sampleQueryPool: string | null;
}

export interface ServiceAppBreakdownRow {
  attribution: string;
  executionCount: number;
  totalScannedOnDemandBytes: number;
  estimatedCostUsd: number;
  sampleContext: string | null;
}

export interface BilledServiceAppBreakdownRow {
  attribution: string;
  billedEventCount: number;
  queryCount: number;
  totalBilledGiB: number;
  estimatedBilledCostUsd: number;
  sampleContext: string | null;
}

// Quadrant Build Plan Q4c (2026-09-23) — mirrors the API's own built-in-view breakdown
// function. Real built-in-tool-view slug detail (e.g. "logs-events") already folded
// into the coarser app-context row above — shown as its own additive table, never
// replacing it.
export interface BuiltInViewBreakdownRow {
  slug: string;
  billedEventCount: number;
  totalBilledGiB: number;
  estimatedBilledCostUsd: number;
}
