import { billedExecutionsDql, BILLED_EXECUTION_COUNT_DQL } from "./billedExecutions";
import { runBilledPieces } from "./billedPieces";
import { loadExecutionGroups, type ExecutionGroup } from "./executionGroups";
import { errorMessage, isResultTruncated, resolveTimeRange, runDqlWithRetry, toNumber, toStr, toStrArray, type TimeRange } from "./dql";
import { resolveRateCard } from "../rateCard";
import { billedQueryCostDql, typeRatesOf, type TypeRates } from "./typeRates";
import { canonicalizeDocumentId, isRealDocumentId } from "./documentId";
import { maskEmail } from "./maskEmail";

// Phase 22, Part B1 — real document-backed asset cost census, independent of the
// recommendation/finding-type functions. This is Actual Asset Cost: measured directly
// from real billing events and real query executions, counted once per billing event
// (deduplicated by the real event.id — the platform's own billing-event identity),
// grouped by canonical documentId + appType. It is NOT derived by summing any
// finding-type's own estimatedCost — a query can appear in multiple finding types, so a
// finding-summed total would double-count the same real cost (see Part C's own
// reconciliation in assetWorkspaceSummary.function.ts).
//
// Real design history (rejected approach, kept here so it isn't reinvented): an earlier
// version of this module tried the same events-first `lookup` shape already proven for
// Query Inventory (bounded `limit` on the events side before the join). That bound is
// necessary there because Query Inventory has no cheap way to know in advance which
// events matter. Here it is actively counterproductive — an arbitrary, UNSORTED
// `limit ${"${N}"}` on the full tenant-wide billing-event stream almost never happens to
// include a document-backed query's events (document-backed traffic is a small fraction
// of total query volume), so the census came back nearly empty. Real, live test: a
// 7,000-event sample surfaced exactly 1 document-backed row out of 74 real notebook
// documents.
//
// Real, working approach instead (no `lookup` at all — avoids both the join-direction
// asymmetry documented in inventoryEnriched.function.ts AND the arbitrary-limit problem
// above): (1) get every document-backed query_id cheaply and completely, straight from
// dt.system.query_executions (a plain fetch/parse/summarize, not a lookup — confirmed
// live this does not hit the lookup-specific crash ceiling even at 70,000+ raw rows);
// (2) for each real document, fetch its own real billing events directly via
// `filter in(query_id, {...that document's own query_ids...})` on dt.system.events — no
// `lookup` operator involved, so neither of its two real defects (join-direction
// asymmetry, silent single-row-pick on a fragmented field) applies. Live-tested at
// real scale: a 1,250-element `in()` clause returned real, correct billed_bytes; a
// 9,244-element clause returned a genuine zero-match result with no error (confirmed
// not a truncation by re-testing a 1,000-element slice of the same set — same zero,
// consistent, not a scale artifact).
//
// Q20-P — billing-first (replaces step (2) above). Real, live-measured: step (2) issued
// one billing query per 1,000 query_ids per document — ~120 (14d) to ~200 (30d) small
// queries for this census alone, the dominant cost of the whole Asset Workspace request
// together with integrationCostCensus.ts. Every billing event already carries the same
// client.source / client.application_context as the execution that produced it, so ONE
// query over the billing events, grouped by the same parsed document_id/app_type, gives
// the same per-document billed bytes. One extra rule keeps it identical to the old
// query_id matching: the old step only counted billing events whose execution is itself
// in the timeframe (its query_ids came from dt.system.query_executions in the same
// window). A billing event's `query_start` equals that execution's own `timestamp`
// (live-checked: 180/180 exact), so billing events are filtered to
// `from <= query_start < to`. Live-verified against the pre-change census on fixed
// 7d/14d/30d windows: 0 per-document differences (without the query_start rule, 30d
// differed on one dashboard: a few executions started seconds before the window).
// Step (1) is unchanged and still decides which documents get a row at all.
const BILLING_MAX_RESULT_RECORDS = 100_000;
// Q21 hardening: the execution grouping (one row per raw document_id x app_type) used to
// run without maxResultRecords, i.e. on Grail's default result cap, with no truncation
// check. Live row counts: 154 groups (14d), 250 (30d). An explicit, generous cap plus the
// same isResultTruncated check the billing query uses means a cut-short document list is
// reported as incomplete instead of silently dropping documents into the residual.
const GROUP_MAX_RESULT_RECORDS = 10_000;
/** The failure entry recorded when the execution grouping itself is truncated: no single
 * document can be named (the missing ones are exactly the ones not returned). */
export const DOCUMENT_GROUP_TRUNCATED_ID = "";
export const DOCUMENT_GROUP_TRUNCATED_REASON = "Document execution grouping was truncated by Grail — some documents have no row";

export interface DocumentCostRow {
  /** Canonical (suffix-stripped) document id: a UUID, or a ready-made/custom slug id
   * (see api/lib/documentId.ts isRealDocumentId). */
  documentId: string;
  /** "dashboard" | "notebook" | other real appType values this tenant produces. */
  appType: string;
  executions: number;
  /** Bytes scanned by those executions (sum of dt.system.query_executions
   * `scanned_bytes`, from the same execution grouping — no extra query). Lets the summary
   * tell a free asset that scanned no data from one whose scanned data was not billed. */
  scannedBytes: number;
  billedGiB: number;
  billedUsd: number;
  affectedUsers: string[];
  /** Real, unmodified (platform-masked, same as every other query_string this app
   * reads) sample query text — one real execution's own text (takeFirst, the same
   * real-sampling convention already used throughout this app), for Part B5's "real
   * sample DQL evidence" requirement even when an asset has zero recommendation
   * findings to supply one. A single representative sample, not a bounded list of every
   * distinct pattern — this census aggregates at the document level, not per-pattern,
   * so a genuinely bounded cost-descending pattern list is a real, disclosed scope
   * reduction, not implemented this round. */
  sampleQueryText: string;
  /** Phase 27d, Part C3: true ONLY when the billing lookup behind this row (since Q20-P
   * the single billing-first query) failed even after retry or came back truncated —
   * `billedUsd`/`billedGiB` are a real, genuine
   * UNDERCOUNT in that case (some real billing events for this document were never
   * counted), never silently presented as the complete figure. */
  costIncomplete: boolean;
}

export interface DocumentCostCensusFailure {
  /** The affected document — or DOCUMENT_GROUP_TRUNCATED_ID ("") for the one census-wide
   * entry recorded when the execution grouping itself was truncated. */
  documentId: string;
  /** Real error message from the failed batch, for diagnostics — not shown verbatim to
   * the customer (see the UI's own honest summary). */
  reason: string;
}

export interface DocumentCostCensusResult {
  rows: DocumentCostRow[];
  /** Phase 27d, Part C3: real documents whose cost is a genuine undercount because at
   * least one of their billing batches failed even after retry. Empty when every batch
   * succeeded — the normal, expected case. Q21: plus one DOCUMENT_GROUP_TRUNCATED_ID entry
   * when the execution grouping was truncated (documents missing entirely). */
  failures: DocumentCostCensusFailure[];
}

interface DocumentQueryIdGroup {
  documentId: string;
  appType: string;
  execCount: number;
  scannedBytes: number;
  affectedUsers: string[];
  sampleQueryText: string;
}

function buildDocumentGroupQuery(timeRange: TimeRange, appTypeFilter?: string, documentIdFilter?: string): string {
  const documentFilter = documentIdFilter ? ` and contains(client.source, "${documentIdFilter}")` : "";
  return `${billedExecutionsDql(timeRange, `(${applicationContextFilter(appTypeFilter)})${documentFilter}`)}
| parse client.source, "LD '/ui/' LD:app_type '/' STRING:document_id"
| filter isNotNull(document_id) and document_id != ""
| sort timestamp desc
| summarize execCount = ${BILLED_EXECUTION_COUNT_DQL}, distinctUsers = collectDistinct(user.email),
    sampleQueryText = takeFirst(query_string),
    scannedBytes = sum(scanned_bytes),
    by: {document_id, app_type}`;
}

/** The census records of every document in the window, from the shared execution groups
 * (api/lib/executionGroups.ts): one record per group, merged per document below. */
export function documentGroupRecords(groups: ExecutionGroup[], appTypeFilter?: "notebook" | "dashboard"): Record<string, unknown>[] {
  const contexts =
    appTypeFilter === "notebook"
      ? ["dynatrace.notebooks"]
      : appTypeFilter === "dashboard"
        ? ["dynatrace.dashboards"]
        : ["dynatrace.notebooks", "dynatrace.dashboards"];
  return groups
    .filter((group) => contexts.includes(group.applicationContext) && group.documentId !== "")
    .map((group) => ({
      document_id: group.documentId,
      app_type: group.appType,
      execCount: group.idsAll,
      distinctUsers: [group.userEmail],
      sampleQueryText: group.queryText,
      scannedBytes: group.scannedBytesAll,
    }));
}

function applicationContextFilter(appTypeFilter?: string): string {
  return appTypeFilter === "notebook"
    ? `client.application_context == "dynatrace.notebooks"`
    : appTypeFilter === "dashboard"
      ? `client.application_context == "dynatrace.dashboards"`
      : `client.application_context == "dynatrace.notebooks" or client.application_context == "dynatrace.dashboards"`;
}

/** Normalises an already-validated timeframe bound to a plain ISO-8601 instant before it
 * is interpolated into DQL (resolveTimeRange has already rejected anything unparseable). */
export function dqlTimestampLiteral(value: string): string {
  return new Date(Date.parse(value)).toISOString();
}

// R3: `rates` adds the billed cost, priced per billing event at its own data type's Query
// rate (event.type, api/lib/typeRates.ts). Without it the query is the pre-R3 bytes-only one.
export function buildDocumentBillingQuery(
  timeRange: TimeRange,
  appTypeFilter?: string,
  documentIdFilter?: string,
  rates?: TypeRates
): string {
  const cost = rates ? `, billedCostUsd = sum(${billedQueryCostDql(rates)})` : "";
  const documentFilter = documentIdFilter ? `\n| filter contains(client.source, "${documentIdFilter}")` : "";
  return `fetch dt.system.events
| filter event.kind == "BILLING_USAGE_EVENT"
| filter matchesValue(event.type, "*Query*")
| filter ${applicationContextFilter(appTypeFilter)}${documentFilter}
| filter query_start >= toTimestamp("${dqlTimestampLiteral(timeRange.from)}") and query_start < toTimestamp("${dqlTimestampLiteral(timeRange.to)}")
| dedup event.id
| parse client.source, "LD '/ui/' LD:app_type '/' STRING:document_id"
| filter isNotNull(document_id) and document_id != ""
| summarize billedBytes = sum(billed_bytes)${cost}, by: {document_id, app_type}`;
}

/** Sums billing-first records into canonical `documentId::appType` keys — the same
 * canonicalisation + re-merge the execution grouping below applies. */
export function sumBilledBytesByDocument(records: Record<string, unknown>[]): Map<string, number> {
  const billed = new Map<string, number>();
  for (const record of records) {
    const canonicalId = canonicalizeDocumentId(toStr(record?.["document_id"]));
    const appType = toStr(record?.["app_type"]);
    if (!isRealDocumentId(canonicalId, appType)) continue;
    const key = `${canonicalId}::${appType}`;
    billed.set(key, (billed.get(key) ?? 0) + toNumber(record?.["billedBytes"]));
  }
  return billed;
}

/** R3: billed cost per canonical `documentId::appType` (records without `billedCostUsd`
 * — the pre-R3 shape — are absent, and the caller prices their bytes at the Logs rate). */
export function sumBilledCostByDocument(records: Record<string, unknown>[]): Map<string, number> {
  const cost = new Map<string, number>();
  for (const record of records) {
    const priced = record?.["billedCostUsd"];
    if (priced === undefined || priced === null) continue;
    const canonicalId = canonicalizeDocumentId(toStr(record?.["document_id"]));
    const appType = toStr(record?.["app_type"]);
    if (!isRealDocumentId(canonicalId, appType)) continue;
    const key = `${canonicalId}::${appType}`;
    cost.set(key, (cost.get(key) ?? 0) + toNumber(priced));
  }
  return cost;
}

interface BillingOutcome {
  /** Billed bytes per `documentId::appType`, or null when the billing query failed after
   * retry or came back truncated. */
  billed: Map<string, number> | null;
  /** R3: billed cost per `documentId::appType` (see sumBilledCostByDocument). */
  billedCost: Map<string, number> | null;
  reason: string;
}

/** Real, live document-backed asset cost census for the selected timeframe.
 * `appTypeFilter`: restrict to "notebook" or "dashboard" (real query-executions
 * `app_type` value, not the census's own output grouping) — pass undefined for both.
 * `documentIdFilter` (Q20-P): price ONE document only (getRecommendation) — the same
 * queries narrowed to that document, so its figures equal its row in the full census. A
 * value that is not a real document id (isRealDocumentId, id-only: a UUID or a slug in the
 * DQL-safe character set) returns no rows. */
export async function computeDocumentCostCensus(
  payload: unknown,
  appTypeFilter?: "notebook" | "dashboard",
  documentIdFilter?: string
): Promise<DocumentCostCensusResult> {
  const timeRange = resolveTimeRange(payload);
  if (documentIdFilter !== undefined && !isRealDocumentId(documentIdFilter)) return { rows: [], failures: [] };

  // The execution grouping, the billing-first query and the rate card are independent —
  // run together. A billing failure (after retry) or a truncated billing result degrades
  // to costIncomplete rows; it never fails the census.
  // R3: the rates are needed to build the billing query (per-type Query rate per event).
  const rateCard = await resolveRateCard();
  const rates = typeRatesOf(rateCard);
  const [groupResult, billingOutcome] = await Promise.all([
    // The whole window reads the shared execution groups (api/lib/executionGroups.ts). One document keeps its
    // own, light query (one query per piece, api/lib/billedPieces.ts), newest piece first so the sample text is
    // the most recent one, as `sort timestamp desc` gave: loading every group for one document's cost is heavier.
    documentIdFilter === undefined
      ? loadExecutionGroups(timeRange).then((groups) => ({ records: documentGroupRecords(groups, appTypeFilter), truncated: false }))
      : runBilledPieces(timeRange, (pieceRange) => buildDocumentGroupQuery(pieceRange, appTypeFilter, documentIdFilter), {
          maxResultRecords: GROUP_MAX_RESULT_RECORDS,
        }).then((result) => ({ records: result.pieces.slice().reverse().flat(), truncated: result.truncated })),
    runDqlWithRetry(buildDocumentBillingQuery(timeRange, appTypeFilter, documentIdFilter, rates), timeRange, {
      maxResultRecords: BILLING_MAX_RESULT_RECORDS,
    }).then(
      (result): BillingOutcome =>
        isResultTruncated(result)
          ? { billed: null, billedCost: null, reason: "Billing result was truncated by Grail" }
          : {
              billed: sumBilledBytesByDocument(result.records as Record<string, unknown>[]),
              billedCost: sumBilledCostByDocument(result.records as Record<string, unknown>[]),
              reason: "",
            },
      (err: unknown): BillingOutcome => ({ billed: null, billedCost: null, reason: errorMessage(err) })
    ),
  ]);
  const queryRatePerGib = rates.query.logs;

  // Canonicalise + re-merge in TypeScript: a single raw sample can still contain more
  // than one raw document_id spelling for the same real document (Phase 21a), and
  // canonicalising DQL-side alone isn't possible since document_id is already the
  // group key by this point.
  const merged = new Map<string, DocumentQueryIdGroup>();
  for (const record of groupResult.records) {
    const rawDocumentId = toStr(record?.["document_id"]);
    const canonicalId = canonicalizeDocumentId(rawDocumentId);
    const appType = toStr(record?.["app_type"]);
    if (!isRealDocumentId(canonicalId, appType)) continue; // real, honest reject of non-document routes
    if (documentIdFilter !== undefined && canonicalId !== documentIdFilter) continue;

    const key = `${canonicalId}::${appType}`;
    let entry = merged.get(key);
    if (!entry) {
      entry = { documentId: canonicalId, appType, execCount: 0, scannedBytes: 0, affectedUsers: [], sampleQueryText: "" };
      merged.set(key, entry);
    }
    entry.execCount += toNumber(record?.["execCount"]);
    entry.scannedBytes += toNumber(record?.["scannedBytes"]);
    for (const u of toStrArray(record?.["distinctUsers"])) {
      if (!entry.affectedUsers.includes(u)) entry.affectedUsers.push(u);
    }
    if (!entry.sampleQueryText) entry.sampleQueryText = toStr(record?.["sampleQueryText"]);
  }

  const groups = Array.from(merged.values());
  const { billed, billedCost, reason } = billingOutcome;

  const rows: DocumentCostRow[] = groups.map((group) => {
    const key = `${group.documentId}::${group.appType}`;
    const billedGiB = (billed?.get(key) ?? 0) / 1073741824;
    const pricedUsd = billedCost?.get(key);
    return {
      documentId: group.documentId,
      appType: group.appType,
      executions: group.execCount,
      scannedBytes: group.scannedBytes,
      billedGiB,
      billedUsd: pricedUsd ?? billedGiB * queryRatePerGib,
      // Security Fix Prompt S2, Part B (Security_Findings.md, S-06): masked at the API
      // boundary — reachable both via assetWorkspaceSummary.function.ts's aggregation
      // AND any other caller of the census logic, which lives here in
      // api/lib/documentCostCensus.ts, so it must be masked at this shared source.
      affectedUsers: group.affectedUsers.map(maskEmail),
      sampleQueryText: group.sampleQueryText,
      costIncomplete: billed === null,
    };
  });

  const failures: DocumentCostCensusFailure[] =
    billed === null ? groups.map((group) => ({ documentId: group.documentId, reason })) : [];
  // Rows that ARE returned keep their real (complete) figures; the truncation is recorded
  // once, census-wide, through the same failures list (→ the response's `incomplete`).
  if (groupResult.truncated) {
    failures.push({ documentId: DOCUMENT_GROUP_TRUNCATED_ID, reason: DOCUMENT_GROUP_TRUNCATED_REASON });
  }

  return { rows, failures };
}
