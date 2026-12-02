// Mirrors the return shapes of the Phase 3 Query Inventory App Functions
// (api/inventory*.function.ts). Kept as plain local types rather than importing from
// api/ — the UI bundle and the App Function sandbox are different runtimes/tsconfigs.
// RealQueryCandidate/RealQueryResolutionStatus are imported from ./recommendations
// instead of re-declared — both files live in the UI bundle's own runtime/tsconfig, so
// the api/-vs-ui/ split above doesn't apply between them (Phase 16).
import type { RealQueryCandidate, RealQueryResolutionStatus } from "./recommendations";

export interface TopQueryIdRow {
  queryId: string;
  billedGiB: number;
  estimatedCostUsd: number;
}

export interface EnrichedInventoryRow {
  timestamp: string;
  dataTable: string;
  userEmail: string;
  applicationContext: string;
  appType: string;
  documentId: string;
  scannedGiB: number;
  /** Phase 22: on-demand scan volume is aggregated (summed) across every internal
   * component row for this query_id — fixes a real defect where a `lookup` picked one
   * arbitrary component instead of the true total. scannedIncludedGiB is the separate
   * included-tier volume, for explaining a genuine Scanned-vs-Billed difference. */
  scannedIncludedGiB: number;
  billedGiB: number;
  /** Real USD estimate: billedGiB (this row's own real billed volume) times the live
   * rate card's Query rate — added after an ad-hoc report that this tab showed correct
   * GiB but no dollar figure at all. See api/inventoryEnriched.function.ts. */
  billedUsd: number;
  /** Platform-masked — realQueryCandidates below is the honest "real" one when
   * resolvable. Unlike the Recommendations tab's grouped rows, this is already a single
   * real execution's own query, not a sample from a group. */
  queryText: string;
  /** Phase 16: same shared realQueryText mechanism used by the Recommendations tab's
   * finding types — see api/lib/realQueryText.ts. */
  realQueryCandidates: RealQueryCandidate[];
  realQueryStatus: RealQueryResolutionStatus;
}

export interface DashboardCostRow {
  dashboardId: string;
  dashboardName: string | null;
  billedGiB: number;
  estimatedCostUsd: number;
  queryCount: number;
}
