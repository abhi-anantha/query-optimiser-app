import { billedExecutionsDql, BILLED_EXECUTION_COUNT_DQL } from "./billedExecutions";
import { runBilledPieces, unionInto, type PieceResult } from "./billedPieces";
import { errorMessage, resolveTimeRange, toNumber, toStr, toStrArray, type TimeRange } from "./dql";
import { resolveIntegrationIdentity } from "./integrationIdentity";
import {
  classKeyForContext,
  DAVIS_CLASS_KEY,
  FALLBACK_APPLICATION_CONTEXT,
  RESOLVED_APP_CONTEXT_FIELD_DQL,
  WORKFLOW_CLASS_KEY,
} from "./contextCostCensus";
import { maskEmail } from "./maskEmail";

// Phase 26c, Part A3 — real, deduplicated ACTUAL cost per real integration identity
// within the "workflow / query API / other" fallback bucket, using the exact same
// discipline as api/lib/documentCostCensus.ts's document-backed census: count every
// real billing event once (dedup by the real event.id), never derive it by summing a
// finding-type function's own estimatedCost.
//
// Phase 27b — broadened from "only the fallback bucket" to EVERY documentId-less,
// non-detector, non-automation context (i.e. every real context that
// `classifyAssetType` in assetWorkspaceSummary.function.ts would label "Query API /
// Integration", not just the ones that fell through to the generic fallback label).
// Real, live-confirmed root cause this phase fixed: a real identity/context with real
// measurable cost but ZERO matching findings across all 6 finding-type functions never
// got a `getAsset()` call at all (that only happens from inside a finding loop), so it
// was invisible in Asset Workspace — not merely uncosted.
//
// Real, live-confirmed defect found and fixed while building this broadened version (do
// not reintroduce): a single combined `summarize ... collectDistinct(query_id) ...,
// by: {resolvedAppContext, client.client_context}` across the whole broadened scope
// silently returned only 27 of the real ~40+ distinct identities, no error raised — and
// broke the ALREADY-WORKING Phase 26c fallback-bucket resolution in the process (its
// `dtctl CLI`/`Unattributed query activity` rows lost their real actual-cost
// measurement). Confirmed live this was NOT a row-count limit (an explicit `| limit
// 20000`, well above the real 10,085-row group count, had zero effect) — the real cause
// is each raw group carrying its own `collectDistinct(query_id)` array, and the combined
// RESULT PAYLOAD across ~10,085 such rows hitting a real size ceiling this DQL engine
// enforces silently rather than erroring. Fixed by never materialising more than one
// context's own query_id array in a single query result: a cheap enumeration query
// (below) with no array aggregation at all reliably lists every real context, then each
// context's own query_ids are fetched in its own individually-scoped query — the same
// "one document's own data at a time" discipline documentCostCensus.ts already uses,
// applied here to a context instead of a document id.
//
// Q20-P — billing-first, two queries instead of 1 + ~26 + ~300-400. Real, live-measured:
// the enumerate → per-context detail → per-1,000-query_id billing batches pipeline above
// was ~90% of the whole Asset Workspace request (7.5s at 14d, 15s at 30d). The payload
// problem it was built around came from carrying every context's
// `collectDistinct(query_id)` array; with billing-first there are no query_id arrays
// at all, so:
// - ONE execution query returns executions / users / sample text per context, keeping
//   `client.client_context` as a group key ONLY for the fallback context (the only one
//   whose identity depends on it) — ~30-40 rows, no arrays besides users;
// - ONE billing query sums billed bytes over the same filters and the same group keys,
//   restricted to billing events whose execution started inside the timeframe
//   (`query_start`, see documentCostCensus.ts for why that keeps it identical to the old
//   query_id matching). Live-verified against the pre-change census on fixed 7d/14d/30d
//   windows: 0 per-identity differences.
//
// Q20-B — the census is now EXECUTION metadata only (executions, affected users, sample
// text, clubbed member count) for every non-document asset key; cost comes from the one
// billing query in api/lib/contextCostCensus.ts, which classifies billing events exactly
// like the Attribution tab so the Quadrant reconciles with it. The population was
// widened to match that table:
// - Bug #7: the rootApp / documentUrl shape exclusion (Q4b/Q4c) is gone — it dropped the
//   built-in Logs app (`dynatrace.logs`, rootApp `client.source`) and classic log events
//   from this census, so those assets had findings but $0 / no cost. Attribution prices
//   them under their own app context, and so does the Quadrant now.
// - Davis anomaly-detector and automation/workflow contexts are included (D1: one asset
//   each, see classKeyForContext).
// - The only exclusion is the Notebook / Dashboard application contexts (priced per
//   document by documentCostCensus.ts). It is null-safe: DQL `not(in(x, ...))` is null
//   for a null x and would drop every execution with no application context at all.
export { FALLBACK_APPLICATION_CONTEXT };
const MAX_RESULT_RECORDS = 100_000;

export interface IntegrationCostRow {
  /** The asset key (classKeyForContext) — the same string used as this asset's
   * sourceContext in assetWorkspaceSummary.function.ts and as the key of
   * contextCostCensus.ts's byClassKey, so the three join by simple equality. */
  identity: string;
  executions: number;
  /** Bytes scanned by those executions (sum of `scanned_bytes`, from the same execution
   * query — no extra query). Lets the summary tell a free asset that scanned no data from
   * one whose scanned data was not billed. */
  scannedBytes: number;
  /** Phase 27b: real affected users for this identity (client_context/app-level
   * activity has no single "owner" the way a document does, but `user.email` is still
   * a real, standard field on every execution) — lets a seeded, finding-less asset row
   * show real affected users instead of an empty list. */
  affectedUsers: string[];
  /** Phase 27b: one real, unmodified (platform-masked) sample query text — lets a
   * seeded, finding-less asset row show real DQL, the same way documentCostCensus.ts's
   * sampleQueryText does for document assets. */
  sampleQueryText: string;
  /** Q20-B: for the clubbed Davis / Workflows assets, how many detectors (distinct
   * `dt.task.id`) / workflows (distinct client.workflow_context) ran in the window. 0 for
   * every other asset; null when the member count query failed. */
  memberCount: number | null;
}

export interface IntegrationCostCensusFailure {
  /** The real context or identity affected. */
  identity: string;
  stage: "detail";
  /** Real error message, for diagnostics — not shown verbatim to the customer. */
  reason: string;
}

export interface IntegrationCostCensusResult {
  rows: IntegrationCostRow[];
  /** A "detail" failure means no execution metadata could be resolved this run. Empty
   * when everything succeeded — the normal, expected case. */
  failures: IntegrationCostCensusFailure[];
}

interface IdentityGroup {
  identity: string;
  execCount: number;
  scannedBytes: number;
  affectedUsers: string[];
  sampleQueryText: string;
}

// Shared filter pipeline — every execution outside the Notebook / Dashboard application
// contexts (null-safe), with the fallback context's client_context kept as a group key
// (the only context whose identity depends on it).
const NON_DOCUMENT_PREFILTER = `isNull(client.application_context) or not(in(client.application_context, {"dynatrace.notebooks", "dynatrace.dashboards"}))`;
const NON_DOCUMENT_POPULATION_PIPELINE = `${RESOLVED_APP_CONTEXT_FIELD_DQL}
| fieldsAdd fallbackClientContext = if(resolvedAppContext == "${FALLBACK_APPLICATION_CONTEXT}", client.client_context)`;

// Billed executions only (api/lib/billedExecutions.ts): users, executions and sample text
// come from queries that have a billing event, counted as distinct query ids.
export const buildIntegrationExecutionQuery = (range: TimeRange) => `${billedExecutionsDql(range, NON_DOCUMENT_PREFILTER)}
| ${NON_DOCUMENT_POPULATION_PIPELINE}
| summarize {execCount = ${BILLED_EXECUTION_COUNT_DQL}, distinctUsers = collectDistinct(user.email), sampleQueryText = takeFirst(query_string), scannedBytes = sum(scanned_bytes)},
    by: {resolvedAppContext, fallbackClientContext}`;

// Members of the clubbed assets: distinct detector task ids / workflow ids per detector or
// automation/workflow context. A separate, narrow query (only these contexts parse
// client_context) run concurrently with the execution query.
export const buildClubbedMembersQuery = (range: TimeRange) => `${billedExecutionsDql(range, NON_DOCUMENT_PREFILTER)}
| ${NON_DOCUMENT_POPULATION_PIPELINE}
| filter resolvedAppContext != "${FALLBACK_APPLICATION_CONTEXT}"
| filter contains(lower(resolvedAppContext), "detector") or contains(lower(resolvedAppContext), "automation") or contains(lower(resolvedAppContext), "workflow")
| parse client.client_context, "JSON:clientContextJson"
| fieldsAdd taskId = clientContextJson[\`dt.task.id\`]
| summarize {workflows = collectDistinct(client.workflow_context), detectors = collectDistinct(taskId)},
    by: {resolvedAppContext}`;

/** The asset key a (context, client_context) group belongs to — classKeyForContext with
 * the fallback context's identity resolved from its client_context (several raw values,
 * e.g. every dtctl version, resolve to one identity). */
export function identityFor(record: Record<string, unknown>): string {
  const context = toStr(record?.["resolvedAppContext"]);
  return classKeyForContext(
    context,
    context === FALLBACK_APPLICATION_CONTEXT ? resolveIntegrationIdentity(toStr(record?.["fallbackClientContext"])) : ""
  );
}

/** Member counts per clubbed asset key: detectors for the Davis key, workflows for the
 * Workflows key (summed over the contexts clubbed into it — distinct per context, and a
 * detector / workflow runs under one context). */
export function sumClubbedMembers(records: Record<string, unknown>[]): Map<string, number> {
  // The ids of one context are collected over every piece of the window (a detector or workflow
  // runs in many pieces), so the union is counted, not the per-piece counts added.
  const byContext = new Map<string, { workflows: string[]; detectors: string[] }>();
  for (const record of records) {
    const context = toStr(record?.["resolvedAppContext"]);
    if (!context) continue;
    const entry = byContext.get(context) ?? { workflows: [], detectors: [] };
    unionInto(entry.workflows, toStrArray(record?.["workflows"]));
    unionInto(entry.detectors, toStrArray(record?.["detectors"]));
    byContext.set(context, entry);
  }
  const members = new Map<string, number>();
  for (const [context, ids] of byContext) {
    const key = classKeyForContext(context, "");
    const count = key === DAVIS_CLASS_KEY ? ids.detectors.length : key === WORKFLOW_CLASS_KEY ? ids.workflows.length : 0;
    members.set(key, (members.get(key) ?? 0) + count);
  }
  return members;
}

type Outcome<T> = { value: T; reason: "" } | { value: null; reason: string };

/** A query outcome that never rejects: a failure after retry, or a truncated result,
 * becomes `{ value: null, reason }` so the census degrades instead of failing. */
function settleQuery<T>(promise: Promise<PieceResult>, map: (records: Record<string, unknown>[]) => T): Promise<Outcome<T>> {
  return promise.then(
    (result): Outcome<T> =>
      result.truncated
        ? { value: null, reason: "Result was truncated by Grail" }
        : // Newest piece first: the sample text is the most recent one.
          { value: map(result.pieces.slice().reverse().flat()), reason: "" },
    (err: unknown): Outcome<T> => ({ value: null, reason: errorMessage(err) })
  );
}

/** Execution metadata for every non-document asset key for the selected timeframe. */
export async function computeIntegrationCostCensus(payload: unknown): Promise<IntegrationCostCensusResult> {
  const timeRange = resolveTimeRange(payload);
  const [executions, members] = await Promise.all([
    settleQuery(runBilledPieces(timeRange, (pieceRange) => buildIntegrationExecutionQuery(pieceRange), { maxResultRecords: MAX_RESULT_RECORDS }), (records) => records),
    settleQuery(runBilledPieces(timeRange, (pieceRange) => buildClubbedMembersQuery(pieceRange), { maxResultRecords: MAX_RESULT_RECORDS }), sumClubbedMembers),
  ]);

  const failures: IntegrationCostCensusFailure[] = [];
  if (executions.value === null) {
    // Real, honest limitation: without the execution query no identity can be resolved
    // at all this run — report it (assetWorkspaceSummary names it as the unattributed
    // remainder) rather than fabricate identities.
    failures.push({ identity: FALLBACK_APPLICATION_CONTEXT, stage: "detail", reason: executions.reason });
    return { rows: [], failures };
  }

  const merged = new Map<string, IdentityGroup>();
  for (const record of executions.value) {
    if (!toStr(record?.["resolvedAppContext"])) continue;
    const identity = identityFor(record);
    let entry = merged.get(identity);
    if (!entry) {
      entry = { identity, execCount: 0, scannedBytes: 0, affectedUsers: [], sampleQueryText: "" };
      merged.set(identity, entry);
    }
    entry.execCount += toNumber(record?.["execCount"]);
    entry.scannedBytes += toNumber(record?.["scannedBytes"]);
    for (const u of toStrArray(record?.["distinctUsers"])) {
      if (!entry.affectedUsers.includes(u)) entry.affectedUsers.push(u);
    }
    if (!entry.sampleQueryText) entry.sampleQueryText = toStr(record?.["sampleQueryText"]);
  }

  const memberCounts = members.value;
  const rows: IntegrationCostRow[] = Array.from(merged.values()).map((group) => ({
    identity: group.identity,
    executions: group.execCount,
    scannedBytes: group.scannedBytes,
    // Security Fix Prompt S2, Part B (Security_Findings.md, S-06): masked at the API
    // boundary — reachable via assetWorkspaceSummary.function.ts's aggregation.
    affectedUsers: group.affectedUsers.map(maskEmail),
    sampleQueryText: group.sampleQueryText,
    memberCount:
      group.identity === DAVIS_CLASS_KEY || group.identity === WORKFLOW_CLASS_KEY
        ? memberCounts === null
          ? null
          : memberCounts.get(group.identity) ?? 0
        : 0,
  }));

  return { rows, failures };
}
