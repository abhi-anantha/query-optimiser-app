import { resolveTimeRange, toNumber, toStr, toStrArray, timeframeInputFailure, type TimeRange } from "./lib/dql";
import { mergeByKey } from "./lib/billedPieces";
import { billedCostShare, loadExecutionGroups, queryFlags, type ExecutionGroup } from "./lib/executionGroups";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { resolveRealQueryText, type RealQueryCandidate, type RealQueryResolutionStatus } from "./lib/realQueryText";
import { fitToByteBudget } from "./lib/queriesBilled";
import { maskEmail } from "./lib/maskEmail";
import { resolveIntegrationIdentity } from "./lib/integrationIdentity";

// Verbatim port of Master Notebook section "Governance — Missing Best Practices
// detection" — Logs-scoped per the Locked Design Decisions (official Dynatrace docs
// only demonstrate the samplingRatio parameter for logs/spans; the no-sampling flag is
// NOT extended to bizevents/metrics without further justification, so this stays
// `table == "logs"` only, exactly as validated). Timeframe applied via runDql's
// defaultTimeframeStart/End, built live from the start.
//
// Phase 7b fix: client.application_context is genuinely null for most ad-hoc/workflow
// queries (confirmed real via the Attribution tab's null-context function output — the same
// field this app already validated in Phase 5). Coalesced here exactly as Dynatrace's
// own "Usage - Logs" reference dashboard does, rather than showing a raw "—" for most
// rows: internal_service_context first, then the raw application_context, then a real
// fallback label.
//
// Requested directly by the user: the table previously only showed "Flags Matched: N" —
// a raw count with no way to tell WHICH of the 4 checks actually failed for a given
// query. The 4 individual booleans were already computed per execution row but were
// being collapsed into a single sum (flagCount) before the summarize, discarding which
// ones fired. Fixed by carrying each individual flag through via its own takeFirst()
// (same sampling convention flagCount itself already used) so the App Function can
// report the real, specific list of failed checks per query.
// Phase 16 enrichment: added document id/app type (parsed from client.source, same
// scalar-field pattern already used by True Duplicate/High-Refresh/Zombie Query/
// Log-to-Metric Candidate) to the group key, so realQueryText can be wired in below.
// Real, expected consequence (confirmed live, not assumed): a meaningful share of these
// rows have no client.source at all (ad-hoc/workflow queries, same reason
// resolvedAppContext needs its own fallback below) — those rows correctly get an empty
// document_id and, downstream, the honest "inaccessible" resolution status (no document
// to even attempt fetching), not a bug.
// Phase 23, Part B2: extracted into a shared builder (originally so a notebook-scoped
// result set could reuse the exact same flag/gate logic). Phase 25 removed the
// notebook-scoped sibling entirely — scopeFilter is now always "" (no app-context
// restriction) — but the parameter is left in place since buildMissingBestPracticesQuery
// itself still cleanly separates "what qualifies" (flags/gate) from "how much to keep."
//
// Phase 25, Part A/B: ranking changed from sorting by totalScannedOnDemandGiB to
// sorting by avgGiBPerExecution instead — a real measured value (totalScannedOnDemandGiB
// divided by execCount), not an invented weighted/composite score. Root cause fixed: cumulative
// scanned volume is not a comparable cross-context signal because execution FREQUENCY
// dominates it — live-confirmed real evidence (Phase 25 Step A1/A2): the unfiltered
// top-30 by totalScannedOnDemandGiB was almost entirely dt.davis.anomaly-detector,
// even though Davis Anomaly Detector's median avgGiBPerExecution is near the LOWEST
// of all app contexts found — its median execCount per query pattern (thousands of
// times dashboards' median) inflates cumulative volume through sheer
// repetition, not real per-execution waste. Ranking by avgGiBPerExecution instead
// produces a real, diverse top-30 (live-confirmed composition: dynatrace.notebooks:10,
// dynatrace.classic.log-events:6, dynatrace.logs:10, dynatrace.dashboards:3,
// workflow/other:1 — zero Davis, zero automations) using only real, already-available
// per-row values.
// Both sources below work from the shared execution groups (api/lib/executionGroups.ts): one query per piece of
// the window for every billed-execution check, so this check adds no query of its own. The four flags are tested
// on the query text there (queryFlags). "No sampling ratio" applies to aggregations only: samplingRatio trades
// accuracy for volume, which only suits count / sum / avg style answers (dt-dql-essentials). Measured live
// (14 days): without that, the flag fired on 97% of queries, 72% of them not aggregations, so it said nothing.

const RANKED_LIMIT = 250;

/** The ranked source: the log queries with at least two of the four flags, the RANKED_LIMIT highest by average
 * GiB per execution. Regrouped by (query, user, context): an execution is in one execution group, so the
 * distinct counts add up. */
export function rankedMissingBestPractices(groups: ExecutionGroup[], limit: number): Record<string, unknown>[] {
  const merged = mergeByKey<ExecutionGroup, Record<string, unknown>>(
    groups.filter((group) => group.tables.logs.ids > 0 && queryFlags(group.queryText).count >= 2),
    (group) => JSON.stringify([group.queryText, group.userEmail, group.resolvedAppContext]),
    (group) => {
      const flags = queryFlags(group.queryText);
      return {
        query_string: group.queryText,
        "user.email": group.userEmail,
        resolvedAppContext: group.resolvedAppContext,
        execCount: 0,
        totalScannedOnDemandGiB: 0,
        billedCostUsd: 0,
        sampleFlags: flags.count,
        flagUnbounded: flags.unbounded,
        flagNoSampling: flags.noSampling,
        flagNoBucket: flags.noBucket,
        flagSelectAll: flags.selectAll,
        sampleAppType: group.appType,
        sampleDocumentId: group.documentId,
        sampleQueryPool: group.queryPool,
        sampleWorkflowContext: group.workflowContext,
        sampleClientContext: group.clientContext,
      };
    },
    (entry, group) => {
      entry.execCount = toNumber(entry.execCount) + group.tables.logs.ids;
      entry.totalScannedOnDemandGiB = toNumber(entry.totalScannedOnDemandGiB) + group.tables.logs.gib;
      entry.billedCostUsd = toNumber(entry.billedCostUsd) + billedCostShare(group, group.tables.logs.gib);
    }
  );
  return Array.from(merged.values())
    .map((entry) => ({ ...entry, avgGiBPerExecution: toNumber(entry.totalScannedOnDemandGiB) / Math.max(toNumber(entry.execCount), 1) }))
    .sort((a, b) => toNumber(b.avgGiBPerExecution) - toNumber(a.avgGiBPerExecution))
    .slice(0, limit);
}

// Scan waste: the queries the ranked list above (top 250 by average GiB per execution) never
// reaches. Selection is by threshold, not by rank, so it does not depend on that limit: every
// billed query group that scanned at least MIN_WASTE_SCAN_GIB and either
// - read buckets that matched nothing: at least WASTE_SHARE of its scan sat in buckets with no
//   matching records, and the query has no bucket restriction (the dt-dql-essentials rule: add a
//   bucket filter; matched_records_ratio is the per-bucket measure it names), or
// - returned no records for at least WASTE_SHARE of its scan.
// Each record of an execution is one bucket, with that bucket's own scanned bytes and matched
// ratio. The metrics and events tables (billed as included) are left out.
export const MIN_WASTE_SCAN_GIB = 100;
export const WASTE_SHARE = 0.5;

/** The scan waste groups over the thresholds above, as records shaped like the ranked source's. */
export function scanWasteGroups(groups: ExecutionGroup[]): Record<string, unknown>[] {
  const records: Record<string, unknown>[] = [];
  for (const group of groups) {
    const scanned = group.gibNz;
    if (!(group.idsNz > 0) || scanned < MIN_WASTE_SCAN_GIB) continue;
    const flags = queryFlags(group.queryText);
    if (!(group.zeroResultGiB >= scanned * WASTE_SHARE || (flags.noBucket && group.emptyBucketGiB >= scanned * WASTE_SHARE))) continue;
    records.push({
      query_string: group.queryText,
      "user.email": group.userEmail,
      resolvedAppContext: group.resolvedAppContext,
      execCount: group.idsNz,
      totalScannedOnDemandGiB: scanned,
      billedCostUsd: billedCostShare(group, scanned),
      avgGiBPerExecution: scanned / Math.max(group.idsNz, 1),
      zeroResultGiB: group.zeroResultGiB,
      emptyBucketGiB: group.emptyBucketGiB,
      matchedBuckets: group.matchedBuckets,
      spanDays: group.spanDays,
      sampleFlags: flags.count,
      flagUnbounded: flags.unbounded,
      flagNoSampling: flags.noSampling,
      flagNoBucket: flags.noBucket,
      flagSelectAll: flags.selectAll,
      sampleAppType: group.appType,
      sampleDocumentId: group.documentId,
      sampleQueryPool: group.queryPool,
      sampleWorkflowContext: group.workflowContext,
      sampleClientContext: group.clientContext,
    });
  }
  return records;
}

/** The ranked records of the window. */
async function rankedRecords(range: TimeRange): Promise<Record<string, unknown>[]> {
  return rankedMissingBestPractices(await loadExecutionGroups(range), RANKED_LIMIT);
}

/** The scan waste records of the window: thresholds, not a rank, select them. */
async function wasteRecords(range: TimeRange): Promise<Record<string, unknown>[]> {
  return scanWasteGroups(await loadExecutionGroups(range));
}

// Phase 25: tile resolution (api/lib/realQueryText.ts) is dashboard-scoped only — see
// runMissingBestPracticesQuery's own comment below. This is the real, confirmed value
// resolvedAppContext takes for a dashboard-sourced row (used elsewhere in this app,
// e.g. Query Inventory's own appContext fast path).
const DASHBOARD_APP_CONTEXT = "dynatrace.dashboards";

export interface MissingBestPracticesRow {
  /** Platform-masked (string literals replaced with "*" by Grail) — realQueryCandidates
   * below is the honest "real" one (or ones, if ambiguous) when resolvable. */
  queryText: string;
  userEmail: string;
  applicationContext: string;
  appType: string;
  documentId: string;
  execCount: number;
  totalScannedOnDemandGiB: number;
  /** The billed cost of these executions (api/lib/executionGroups.ts), priced per billing event; the share of the
   * query's cost that belongs to the table(s) this check reads. */
  billedCostUsd: number;
  /** Phase 25: real per-execution scanned volume (totalScannedOnDemandGiB / execCount)
   * — the ranking signal this finding is now sorted by, since cumulative volume is not
   * comparable across app contexts of wildly different execution frequency. */
  avgGiBPerExecution: number;
  sampleFlags: number;
  /** Requested directly by the user: which specific checks failed, not just a count.
   * Human-readable labels, e.g. ["Unbounded scan limit", "No sampling ratio"]. */
  flaggedChecks: string[];
  /** Phase 19: real `query_pool` sample value — see the identical field on the
   * Log-to-Metric Candidate row type for why (Asset Workspace's asset-type
   * classification). */
  queryPool: string;
  /** Phase 19: real workflow instance id, when present (client.workflow_context). */
  workflowContext: string;
  /** Security Fix Prompt S2, Part D2 (Security_Findings.md, D-audit): previously the
   * raw client.client_context sample itself — never consumed by the UI (only by
   * assetWorkspaceSummary.function.ts's own server-side aggregation), so it left the
   * API unnecessarily on every row. Now the already-resolved, human-readable label
   * (api/lib/integrationIdentity.ts) instead. */
  resolvedIntegrationIdentity: string;
  /** Phase 16: same shared realQueryText mechanism now applied to all 6 finding types —
   * see api/lib/realQueryText.ts. Empty when documentId is empty (a real, expected case
   * for ad-hoc/workflow queries with no client.source) or when resolution otherwise
   * fails; realQueryStatus below says why. */
  realQueryCandidates: RealQueryCandidate[];
  realQueryStatus: RealQueryResolutionStatus;
}

function toBool(value: unknown): boolean {
  return value === true || value === "true";
}

// Phase 23, Part B2 / Phase 25: shared mapping + realQueryText resolution.
//
// Phase 24, Part A / Phase 25 (per-row): `skipTileResolution` — api/lib/realQueryText.ts's
// own header comment already establishes tile resolution is scoped to DASHBOARD
// documents only ("notebook documents are a different, unconfirmed shape"). Calling
// resolveRealQueryText for a non-dashboard row's real documentId doesn't just waste a
// real document fetch — it produces a genuinely MISLEADING status: live-confirmed
// (Asset Workspace detail panel, one dashboard asset, a
// notebook) that the real fetch attempt for a real, valid non-dashboard document id
// returns `inaccessible` (implying a permission/deletion failure), not `no_matching_tile`
// — because `resolveRealQueryText`'s only two non-match outcomes are "the fetch itself
// failed" (`inaccessible`) or "fetched fine, no tile shape matched" (`no_matching_tile`),
// and a non-dashboard document's real shape apparently fails the fetch/parse path
// entirely. Since this call is structurally guaranteed to never produce a real tile
// match for a non-dashboard row, tile resolution now runs PER ROW, keyed on the row's
// own resolvedAppContext — Phase 25 consolidated the global and (former) notebook-scoped
// functions into one query returning rows from every app context, so a single
// function-level flag can no longer express "dashboards get real resolution, everyone
// else gets not_applicable" the way the old two-function split did.
export async function runMissingBestPracticesQuery(
  fetchRecords: (range: TimeRange) => Promise<Record<string, unknown>[]>,
  payload: unknown
): Promise<MissingBestPracticesRow[]> {
  const range = resolveTimeRange(payload);
  const records = await fetchRecords(range);
  const rows: Omit<MissingBestPracticesRow, "realQueryCandidates" | "realQueryStatus">[] = records.map(
    (record) => {
      const flaggedChecks: string[] = [];
      if (toBool(record?.["flagUnbounded"])) flaggedChecks.push("Unbounded scan limit (scanLimitGBytes: -1)");
      if (toBool(record?.["flagNoSampling"])) flaggedChecks.push("No sampling ratio");
      if (toBool(record?.["flagNoBucket"])) flaggedChecks.push("No bucket restriction");
      if (toBool(record?.["flagSelectAll"])) flaggedChecks.push("No field selection (fetches all fields)");
      flaggedChecks.push(...scanWasteChecks(record));
      return {
        queryText: toStr(record?.["query_string"]),
        // Security Fix Prompt S2, Part B (Security_Findings.md, S-06): masked at the
        // API boundary — this field previously left the server unmasked.
        userEmail: maskEmail(toStr(record?.["user.email"])),
        applicationContext: toStr(record?.["resolvedAppContext"]),
        appType: toStr(record?.["sampleAppType"]),
        documentId: toStr(record?.["sampleDocumentId"]),
        execCount: toNumber(record?.["execCount"]),
        totalScannedOnDemandGiB: toNumber(record?.["totalScannedOnDemandGiB"]),
        billedCostUsd: toNumber(record?.["billedCostUsd"]),
        avgGiBPerExecution: toNumber(record?.["avgGiBPerExecution"]),
        sampleFlags: toNumber(record?.["sampleFlags"]),
        flaggedChecks,
        queryPool: toStr(record?.["sampleQueryPool"]),
        workflowContext: toStr(record?.["sampleWorkflowContext"]),
        resolvedIntegrationIdentity: resolveIntegrationIdentity(toStr(record?.["sampleClientContext"])),
      };
    }
  );

  const resolutions = await Promise.all(
    rows.map((row) =>
      row.applicationContext === DASHBOARD_APP_CONTEXT
        ? resolveRealQueryText(row.documentId ? [row.documentId] : [], row.queryText)
        : Promise.resolve({ candidates: [], status: "not_applicable" as const })
    )
  );

  return rows.map((row, index) => ({
    ...row,
    realQueryCandidates: resolutions[index].candidates,
    realQueryStatus: resolutions[index].status,
  }));
}

/** Marks the part of a scan waste check that names buckets: it stays in the app and is never sent to Assist. */
export const BUCKET_NAMES_MARKER = ". Matched in: ";

/** The scan waste reasons of one record (none for a record of the ranked query, which has no
 * waste measures). Wording follows the dt-dql-essentials rules (bucket filter, shortest timeframe). */
function scanWasteChecks(record: Record<string, unknown> | null): string[] {
  const scanned = toNumber(record?.["totalScannedOnDemandGiB"]);
  const empty = toNumber(record?.["emptyBucketGiB"]);
  const zero = toNumber(record?.["zeroResultGiB"]);
  const spanDays = toNumber(record?.["spanDays"]);
  if (!(scanned > 0)) return [];
  const checks: string[] = [];
  const gib = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 0 });
  const pct = (value: number) => Math.round((value / scanned) * 100);
  if (toBool(record?.["flagNoBucket"]) && empty >= scanned * WASTE_SHARE) {
    const matched = toStrArray(record?.["matchedBuckets"]).filter(Boolean).sort();
    checks.push(
      `Bucket scan: ${pct(empty)}% of the scan (${gib(empty)} GiB) was in buckets with no matching records${BUCKET_NAMES_MARKER}${
        matched.length > 0 ? matched.slice(0, 5).join(", ") + (matched.length > 5 ? ` and ${matched.length - 5} more` : "") : "no bucket"
      }`
    );
  }
  if (zero >= scanned * WASTE_SHARE) checks.push(`No records returned for ${pct(zero)}% of the scan (${gib(zero)} GiB)`);
  if (spanDays > 7) checks.push(`Wide timeframe: ${Math.round(spanDays)} days`);
  return checks;
}

function rowKey(row: Pick<MissingBestPracticesRow, "queryText" | "userEmail" | "applicationContext" | "documentId">): string {
  return [row.queryText, row.userEmail, row.applicationContext, row.documentId].join("\u0000");
}

/** The ranked rows, unchanged, plus the scan waste rows: a waste row for the same query, user,
 * context and document adds its reasons to the ranked row; any other waste row is added. */
export function mergeScanWasteRows(ranked: MissingBestPracticesRow[], waste: MissingBestPracticesRow[]): MissingBestPracticesRow[] {
  const byKey = new Map(ranked.map((row) => [rowKey(row), row]));
  const added: MissingBestPracticesRow[] = [];
  for (const row of waste) {
    const existing = byKey.get(rowKey(row));
    if (existing) {
      for (const check of row.flaggedChecks) if (!existing.flaggedChecks.includes(check)) existing.flaggedChecks.push(check);
    } else {
      byKey.set(rowKey(row), row);
      added.push(row);
    }
  }
  return [...ranked, ...added.sort((a, b) => b.totalScannedOnDemandGiB - a.totalScannedOnDemandGiB)];
}

/** Every row: the ranked list plus every scan waste row. The Asset Workspace summary calls this in the
 * same process, so there is no response size limit on it. `payload` must already be validated. */
export async function missingBestPracticesRows(payload: unknown): Promise<MissingBestPracticesRow[]> {
  // Both at once: the ranked list (limit 250) and the scan waste check (a threshold, no row limit).
  const [ranked, waste] = await Promise.all([
    runMissingBestPracticesQuery(rankedRecords, payload),
    runMissingBestPracticesQuery(wasteRecords, payload),
  ]);
  return mergeScanWasteRows(ranked, waste);
}

/** The most rows JSON one HTTP response carries (a function response is limited to about 5 MB; the classic
 * Recommendations tab reads this one). Ranked rows come first, then scan waste rows by scan, so a longer window
 * keeps the biggest. */
const RESPONSE_BYTE_BUDGET = 4_000_000;

export default async function (payload: unknown = undefined): Promise<MissingBestPracticesRow[] | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  return fitToByteBudget(await missingBestPracticesRows(payload), RESPONSE_BYTE_BUDGET);
}
