import { resolveTimeRange, runDqlWithRetry, toNumber, toStr, type TimeRange, timeframeInputFailure } from "./lib/dql";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { resolveRealQueryText, type RealQueryCandidate, type RealQueryResolutionStatus } from "./lib/realQueryText";
import { resolveRateCard } from "./rateCard";
import { billedQueryCostDql, queryRateForEventType, typeRatesOf, type TypeRates } from "./lib/typeRates";
import { runWithConcurrencyLimit, MAX_CONCURRENT_QUERIES } from "./lib/concurrency";
import { buildTruncateAtQuestionMarkDql } from "./lib/clientSourceParse";
import { maskEmail } from "./lib/maskEmail";
import { filterRealQueryIds } from "./lib/queryId";
import {
  buildInventoryFilterDql,
  resolveFilterClauses,
  validateInventoryFilterValue,
  type InventoryFilterClause,
} from "./lib/inventoryFilterContract";

// Security Fix Prompt S2, Part A: replaced with validateInventoryFilterValue (see
// api/lib/inventoryFilterContract.ts) — the old naive `.replace(/"/g, '\\"')` escaping
// was live-proven bypassable via a trailing backslash (Security_Findings.md, S-13),
// crashing this endpoint. The new policy rejects unsafe values outright rather than
// attempting to escape them.
function resolveFilterUserEmail(payload: unknown): string | null {
  if (payload && typeof payload === "object") {
    const { filterUserEmail } = payload as { filterUserEmail?: unknown };
    if (typeof filterUserEmail === "string" && filterUserEmail.length > 0) {
      return validateInventoryFilterValue(filterUserEmail, "filterUserEmail");
    }
  }
  return null;
}

// Ad-hoc user report ("appContext = dynatrace.notebooks still returns no rows even
// though the value is real and correctly spelled"): investigated fresh. Confirmed the
// FilterField/DQL conversion is correct (produces `matchesValue(exec.resolvedAppContext,
// "dynatrace.notebooks")`, verified against the real installed parser). The real cause
// is `buildFilteredQuery`'s own FILTERED_EVENTS_LIMIT sample: live-tested, a real
// 7,000-event sample resolved only ~100 rows to a real query_execution match at all
// (6,900/7,000 came back null — most tenant billing-event volume has no
// resolvedAppContext, e.g. Davis Anomaly Detector), and NONE of those ~100 were
// notebook-context — despite 14,087 real notebook executions existing in the same
// window. The sample isn't randomized (same rows recur on repeated runs), so a
// low-prevalence context like notebooks can be reproducibly, permanently invisible to
// the general filtered path, not just occasionally missed.
function resolveFilterAppContext(payload: unknown): string | null {
  if (payload && typeof payload === "object") {
    const { filterAppContext } = payload as { filterAppContext?: unknown };
    if (typeof filterAppContext === "string" && filterAppContext.length > 0) {
      return validateInventoryFilterValue(filterAppContext, "filterAppContext");
    }
  }
  return null;
}

// Verbatim port of Master Notebook section "Inventory — Enrich top query_ids with bucket,
// app, user, DQL, doc_id" for the DEFAULT (unfiltered) case. The confirmed scale-safe
// join mechanism: the billing side is sorted and bounded BEFORE the lookup executes,
// combined with executionOrder: leftFirst. Do not raise this DEFAULT (unfiltered) bound
// without re-validating at scale (build plan's Phase 3 notes) and do not remove it.
//
// Phase 22 fix (real, confirmed defect, Phase 21a): `dt.system.query_executions`
// fragments `scanned_bytes.on_demand`/`scanned_bytes.included` across MULTIPLE physical
// rows per single `query_id` (confirmed live: 13 rows for one real query_id, values from
// 394,061 to 78,112,913,481 bytes). Selecting these fields through a `lookup` with no
// aggregation silently picks ONE arbitrary row instead of the true total (confirmed: it
// picked the smallest, 394,061). Fixed by aggregating INSIDE the lookup subquery with a
// real `summarize ... sum(scanned_bytes.on_demand), sum(scanned_bytes.included) ..., by:
// {query_id}` before the lookup ever runs, so exactly one correctly-summed row exists
// per query_id going into the join — `takeFirst()` for the other fields (queryText,
// dataTable, userEmail, resolvedAppContext, clientSource) is safe since they are
// constant across every component row of the same execution (confirmed live). Live-
// verified against the exact query_id from Phase 21a: the summed scannedOnDemandBytes
// (171,763,899,403) now matches that query's real billed_bytes exactly.
function buildDefaultQuery(): string {
  return `fetch dt.system.events
| filter event.kind == "BILLING_USAGE_EVENT"
| filter matchesValue(event.type, "*Query*")
| dedup event.id
| sort billed_bytes desc
| limit 50
| lookup [
    fetch dt.system.query_executions
    | fieldsAdd resolvedAppContext = if(isNotNull(client.internal_service_context), client.internal_service_context,
        else: if(isNotNull(client.application_context), client.application_context,
        else: "workflow / query API / other"))
    | summarize scannedOnDemandBytes = sum(scanned_bytes.on_demand),
        scannedIncludedBytes = sum(scanned_bytes.included),
        queryText = takeFirst(query_string), dataTable = takeFirst(table),
        userEmail = takeFirst(user.email), resolvedAppContext = takeFirst(resolvedAppContext),
        clientSource = takeFirst(client.source),
        by: {query_id}
  ],
  sourceField: query_id,
  lookupField: query_id,
  executionOrder: leftFirst,
  prefix: "exec."
| parse exec.clientSource, "LD '/ui/' LD:app_type '/' STRING:rawdocid"
${buildTruncateAtQuestionMarkDql("rawdocid", "document_id")}
| fieldsAdd billedGiB = toDouble(billed_bytes) / 1073741824.0
| fieldsAdd scannedGiB = toDouble(exec.scannedOnDemandBytes) / 1073741824.0
| fieldsAdd scannedIncludedGiB = toDouble(exec.scannedIncludedBytes) / 1073741824.0
| fields timestamp, event.type, exec.dataTable, exec.userEmail, exec.resolvedAppContext, app_type, document_id, scannedGiB, scannedIncludedGiB, billedGiB, exec.queryText
| sort billedGiB desc
| dedup exec.queryText`;
}

// Restored fast path (see ui/app/lib/inventoryFilter.ts's own comment for the full
// story): identical shape to buildDefaultQuery above (same lookup + "exec." prefix
// mechanism, same field names — mapDefaultRecord below handles both), except the
// billing side is pre-filtered to this one user's own events BEFORE the sort/limit/
// lookup (real, already-scale-safe: one user's own event volume is inherently small
// relative to the tenant-wide stream), and the limit is raised to 500. Previously
// validated live against a real tenant user (>=1000 distinct queries, none of them
// individually large enough to rank in the unfiltered top-50 sample) and confirmed
// working — kept as the authoritative path for this one case rather than routed
// through the general (unproven-at-scale) flipped-join path below.
function buildUserFastPathQuery(filterUserEmail: string): string {
  return `fetch dt.system.events
| filter event.kind == "BILLING_USAGE_EVENT"
| filter matchesValue(event.type, "*Query*")
| filter user.email == "${filterUserEmail}"
| dedup event.id
| sort billed_bytes desc
| limit 500
| lookup [
    fetch dt.system.query_executions
    | fieldsAdd resolvedAppContext = if(isNotNull(client.internal_service_context), client.internal_service_context,
        else: if(isNotNull(client.application_context), client.application_context,
        else: "workflow / query API / other"))
    | summarize scannedOnDemandBytes = sum(scanned_bytes.on_demand),
        scannedIncludedBytes = sum(scanned_bytes.included),
        queryText = takeFirst(query_string), dataTable = takeFirst(table),
        userEmail = takeFirst(user.email), resolvedAppContext = takeFirst(resolvedAppContext),
        clientSource = takeFirst(client.source),
        by: {query_id}
  ],
  sourceField: query_id,
  lookupField: query_id,
  executionOrder: leftFirst,
  prefix: "exec."
| parse exec.clientSource, "LD '/ui/' LD:app_type '/' STRING:rawdocid"
${buildTruncateAtQuestionMarkDql("rawdocid", "document_id")}
| fieldsAdd billedGiB = toDouble(billed_bytes) / 1073741824.0
| fieldsAdd scannedGiB = toDouble(exec.scannedOnDemandBytes) / 1073741824.0
| fieldsAdd scannedIncludedGiB = toDouble(exec.scannedIncludedBytes) / 1073741824.0
| fields timestamp, event.type, exec.dataTable, exec.userEmail, exec.resolvedAppContext, app_type, document_id, scannedGiB, scannedIncludedGiB, billedGiB, exec.queryText
| sort billedGiB desc
| dedup exec.queryText`;
}

// Real fix for the appContext visibility gap documented above: a dedicated fast path,
// mirroring buildUserFastPathQuery's own real-world-proven shape but adapted for a
// field (resolvedAppContext) that lives on dt.system.query_executions, not on
// dt.system.events — so the same "pre-filter events before the lookup" trick used for
// `user` doesn't apply here. Instead: (1) cheaply fetch every REAL matching execution
// straight from query_executions (a plain filter/sort/limit/summarize, no `lookup` —
// confirmed live, Phase 22, this does not hit the lookup-specific crash ceiling even at
// 70,000+ raw rows), sorted by real recency so a high-volume context (e.g. Davis
// Anomaly Detector, tens of millions of executions) still returns its most recent real
// activity rather than an arbitrary/empty slice; (2) look up each real, resulting
// query_id's real billed_bytes via the SAME proven `in(query_id, {batch})` mechanism
// already live-tested in api/lib/documentCostCensus.ts (Phase 22) — no `lookup`
// operator at all here either, so neither of its two real defects applies.
const APPCONTEXT_RAW_LIMIT = 5000;
const APPCONTEXT_BATCH_SIZE = 1000;

interface AppContextGroup {
  queryId: string;
  scannedOnDemandBytes: number;
  scannedIncludedBytes: number;
  queryText: string;
  dataTable: string;
  userEmail: string;
  resolvedAppContext: string;
  clientSource: string;
  timestamp: string;
}

function buildAppContextGroupQuery(filterAppContext: string): string {
  return `fetch dt.system.query_executions
| filter status == "SUCCEEDED"
| fieldsAdd resolvedAppContext = if(isNotNull(client.internal_service_context), client.internal_service_context,
    else: if(isNotNull(client.application_context), client.application_context,
    else: "workflow / query API / other"))
| filter resolvedAppContext == "${filterAppContext}"
| sort timestamp desc
| limit ${APPCONTEXT_RAW_LIMIT}
| summarize scannedOnDemandBytes = sum(scanned_bytes.on_demand),
    scannedIncludedBytes = sum(scanned_bytes.included),
    queryText = takeFirst(query_string), dataTable = takeFirst(table),
    userEmail = takeFirst(user.email), resolvedAppContext = takeFirst(resolvedAppContext),
    clientSource = takeFirst(client.source), timestamp = takeFirst(timestamp),
    by: {query_id}`;
}

// R3: billed cost priced per billing event at its own data type's Query rate (event.type).
function buildAppContextBillingBatchQuery(queryIdBatch: string[], rates: TypeRates): string {
  // Security Fix Prompt S2, Part D4: defensive shape check before interpolation — see
  // api/lib/queryId.ts's own header comment for why this is defense-in-depth, not a
  // fix for a reachable issue.
  const inClause = filterRealQueryIds(queryIdBatch).map((q) => `"${q}"`).join(", ");
  return `fetch dt.system.events
| filter event.kind == "BILLING_USAGE_EVENT"
| filter matchesValue(event.type, "*Query*")
| filter in(query_id, {${inClause}})
| dedup event.id
| summarize billedBytes = sum(billed_bytes), billedCostUsd = sum(${billedQueryCostDql(rates)}), by: {query_id}`;
}

async function runAppContextFastPath(filterAppContext: string, timeRange: TimeRange): Promise<EnrichedInventoryRow[]> {
  const [groupResult, rateCard] = await Promise.all([
    runDqlWithRetry(buildAppContextGroupQuery(filterAppContext), timeRange),
    resolveRateCard(),
  ]);

  const groups: AppContextGroup[] = groupResult.records.map((record) => {
    const r = record as Record<string, unknown>;
    return {
      queryId: toStr(r["query_id"]),
      scannedOnDemandBytes: toNumber(r["scannedOnDemandBytes"]),
      scannedIncludedBytes: toNumber(r["scannedIncludedBytes"]),
      queryText: toStr(r["queryText"]),
      dataTable: toStr(r["dataTable"]),
      userEmail: toStr(r["userEmail"]),
      resolvedAppContext: toStr(r["resolvedAppContext"]),
      clientSource: toStr(r["clientSource"]),
      timestamp: toStr(r["timestamp"]),
    };
  });

  const rates = typeRatesOf(rateCard);
  const batches: string[][] = [];
  for (let i = 0; i < groups.length; i += APPCONTEXT_BATCH_SIZE) {
    batches.push(groups.slice(i, i + APPCONTEXT_BATCH_SIZE).map((g) => g.queryId));
  }
  const batchResults = await runWithConcurrencyLimit(batches, MAX_CONCURRENT_QUERIES, async (batch) => {
    const result = await runDqlWithRetry(buildAppContextBillingBatchQuery(batch, rates), timeRange);
    return result.records;
  });
  const billedByQueryId = new Map<string, number>();
  const billedCostByQueryId = new Map<string, number>();
  for (const batchRecords of batchResults) {
    for (const record of batchRecords) {
      billedByQueryId.set(toStr(record["query_id"]), toNumber(record["billedBytes"]));
      billedCostByQueryId.set(toStr(record["query_id"]), toNumber(record["billedCostUsd"]));
    }
  }

  const rows: EnrichedInventoryRow[] = groups
    .filter((g) => billedByQueryId.has(g.queryId))
    .map((g): EnrichedInventoryRow => {
      const scannedGiB = g.scannedOnDemandBytes / 1073741824;
      const scannedIncludedGiB = g.scannedIncludedBytes / 1073741824;
      const billedGiB = (billedByQueryId.get(g.queryId) ?? 0) / 1073741824;
      const parsed = /\/ui\/([^/]+)\/([^?/]+)/.exec(g.clientSource);
      return {
        timestamp: g.timestamp,
        dataTable: g.dataTable,
        userEmail: g.userEmail,
        applicationContext: g.resolvedAppContext,
        appType: parsed ? parsed[1] : "",
        documentId: parsed ? parsed[2] : "",
        scannedGiB,
        scannedIncludedGiB,
        billedGiB,
        billedUsd: billedCostByQueryId.get(g.queryId) ?? 0,
        queryText: g.queryText,
        realQueryCandidates: [],
        realQueryStatus: "not_applicable",
      };
    })
    .sort((a, b) => b.billedGiB - a.billedGiB);

  // Matches every other path's own `| dedup exec.queryText` after `| sort billedGiB
  // desc` — one representative row per distinct query text, keeping the highest-cost
  // instance (first occurrence after the sort above).
  const seenQueryText = new Set<string>();
  const dedupedRows = rows.filter((row) => {
    if (seenQueryText.has(row.queryText)) return false;
    seenQueryText.add(row.queryText);
    return true;
  });

  const resolutions = await Promise.all(
    dedupedRows.map((row) => resolveRealQueryText(row.documentId ? [row.documentId] : [], row.queryText))
  );
  return dedupedRows.map((row, index) => ({
    ...row,
    realQueryCandidates: resolutions[index].candidates,
    realQueryStatus: resolutions[index].status,
  }));
}

// General path: used for every OTHER filter shape (table/appContext/documentId, or any
// compound filter).
//
// Real, major bug found and fixed (live tenant test, ad-hoc user report — "Query
// Inventory filter is broken"): the previous version of this path flipped the join to
// start from dt.system.query_executions and look up INTO dt.system.events for
// billed_bytes. That join direction is NOT symmetric in this engine/tenant: it returned
// `billed_bytes: null` for EVERY row, even for query_ids with a confirmed, real billing
// event (directly queryable). Confirmed via a minimal reproduction with no intervening
// fieldsAdd/fieldsRename/parse steps, and independent of `executionOrder: leftFirst`
// (tested both ways, both null). Reversing the direction — starting from
// dt.system.events and looking up INTO dt.system.query_executions, the same direction
// buildDefaultQuery above already uses — returns real, correct, non-null billed_bytes.
// So this path now uses that same proven direction. It also carries a SECOND, newly
// discovered real requirement: omitting `prefix:` on this lookup (to keep the
// right-hand fields under their own natural names) made every looked-up field come
// back null for every row, even though `sourceField`/`lookupField` matched correctly
// (billed_bytes from the LEFT side was still present) — confirmed live by comparing an
// identical query with and without `prefix: "exec."`. So this path now mirrors
// buildDefaultQuery's own structure exactly: `prefix: "exec."` on the lookup, and
// `parse` applied AFTER the lookup against `exec.client.source` (not inside the
// subquery) to produce unprefixed app_type/document_id, matching the default query's
// convention. `filterDql` is applied after that parse, against these exec.-prefixed
// (or, for app_type/document_id, freshly-parsed unprefixed) field names —
// ui/app/lib/inventoryFilter.ts's keyMap targets these names.
//
// Real, empirically-tested scale ceiling on the events (left/source) side before the
// lookup: limit 10,000/20,000/50,000/100,000 all crashed the query
// (`code 540, "Execution crashed", UNCAUGHT_EXCEPTION`); limit 7,000 and 5,000 both
// worked, returning real non-null billed_bytes. FILTERED_EVENTS_LIMIT is set to 7,000
// with that safety margin already priced in — do not raise it without re-testing.
//
// Real, accepted tradeoff (flagged, not hidden): because the row bound now applies to
// the billing-events side BEFORE the lookup rather than to the full filtered result,
// this is a bounded sample of the timeframe's billing events (whichever 7,000 the
// engine returns first), not an exhaustive scan of every matching query — see
// QueryInventory.tsx's own note near its FilterField for the resulting user-facing
// wording.
const FILTERED_EVENTS_LIMIT = 7000;
const FILTERED_LIMIT = 2000;

function buildFilteredQuery(filterClauses: InventoryFilterClause[]): string {
  const filterDql = buildInventoryFilterDql(filterClauses);
  return `fetch dt.system.events
| filter event.kind == "BILLING_USAGE_EVENT"
| filter matchesValue(event.type, "*Query*")
| dedup event.id
| limit ${FILTERED_EVENTS_LIMIT}
| lookup [
    fetch dt.system.query_executions
    | fieldsAdd resolvedAppContext = if(isNotNull(client.internal_service_context), client.internal_service_context,
        else: if(isNotNull(client.application_context), client.application_context,
        else: "workflow / query API / other"))
    | summarize scannedOnDemandBytes = sum(scanned_bytes.on_demand),
        scannedIncludedBytes = sum(scanned_bytes.included),
        queryText = takeFirst(query_string), dataTable = takeFirst(table),
        userEmail = takeFirst(user.email), resolvedAppContext = takeFirst(resolvedAppContext),
        clientSource = takeFirst(client.source),
        by: {query_id}
  ],
  sourceField: query_id,
  lookupField: query_id,
  executionOrder: leftFirst,
  prefix: "exec."
| parse exec.clientSource, "LD '/ui/' LD:app_type '/' STRING:rawdocid"
${buildTruncateAtQuestionMarkDql("rawdocid", "document_id")}
${filterDql}
| fieldsAdd billedGiB = toDouble(billed_bytes) / 1073741824.0
| fieldsAdd scannedGiB = toDouble(exec.scannedOnDemandBytes) / 1073741824.0
| fieldsAdd scannedIncludedGiB = toDouble(exec.scannedIncludedBytes) / 1073741824.0
| fields timestamp, event.type, exec.dataTable, exec.userEmail, exec.resolvedAppContext, app_type, document_id, scannedGiB, scannedIncludedGiB, billedGiB, exec.queryText
| sort billedGiB desc
| dedup exec.queryText
| limit ${FILTERED_LIMIT}`;
}

export interface EnrichedInventoryRow {
  timestamp: string;
  dataTable: string;
  userEmail: string;
  applicationContext: string;
  appType: string;
  documentId: string;
  scannedGiB: number;
  /** Phase 22: `scanned_bytes.included` (the included-tier volume, distinct from the
   * on-demand `scannedGiB`), summed with the same real fix as scannedGiB — see that
   * field's comment. Included alongside Scanned/Billed/Est. Cost so a genuine
   * Scanned-vs-Billed difference (e.g. included-tier savings) can be explained rather
   * than looking like unexplained missing data. */
  scannedIncludedGiB: number;
  billedGiB: number;
  /** Real, confirmed-accurate USD estimate: billedGiB (the ACTUAL billed volume from
   * this query's own real billing event, not an assumption) times this tenant's live,
   * editable Query rate from the rate card — see api/rateCard.ts. Ad-hoc user report
   * (2026-09-15): every row's real GiB cost was already correct (independently
   * verified for a real notebook query by looking up its billing event directly), but
   * Query Inventory never converted it to a dollar figure at all — every other tab that
   * shows a cost (Recommendations, Rate Card Validation) already does. This is the same
   * rate-card mechanism those tabs use, applied to the REAL billed GiB this tab already
   * has (more accurate than those tabs' own scanned-GiB-based estimate, which has no
   * billing-event join available to them). */
  billedUsd: number;
  /** Platform-masked (string literals replaced with "*" by Grail) — realQueryCandidates
   * below is the honest "real" one (or ones, if ambiguous) when resolvable. Unlike the
   * Recommendations tab's grouped/aggregated rows, this is already a single real
   * execution's own query, not a sample from a group. */
  queryText: string;
  /** Phase 16: same shared realQueryText mechanism used by the Recommendations tab's
   * finding types — see api/lib/realQueryText.ts. */
  realQueryCandidates: RealQueryCandidate[];
  realQueryStatus: RealQueryResolutionStatus;
}

type BareEnrichedInventoryRow = Omit<EnrichedInventoryRow, "realQueryCandidates" | "realQueryStatus" | "billedUsd"> & {
  /** R3: the billing event's type, for its data type's Query rate. Not returned. */
  billingEventType: string;
};

function mapDefaultRecord(record: Record<string, unknown>): BareEnrichedInventoryRow {
  return {
    timestamp: toStr(record?.["timestamp"]),
    dataTable: toStr(record?.["exec.dataTable"]),
    userEmail: toStr(record?.["exec.userEmail"]),
    applicationContext: toStr(record?.["exec.resolvedAppContext"]),
    appType: toStr(record?.["app_type"]),
    documentId: toStr(record?.["document_id"]),
    scannedGiB: toNumber(record?.["scannedGiB"]),
    scannedIncludedGiB: toNumber(record?.["scannedIncludedGiB"]),
    billedGiB: toNumber(record?.["billedGiB"]),
    queryText: toStr(record?.["exec.queryText"]),
    billingEventType: toStr(record?.["event.type"]),
  };
}

// Security Fix Prompt S2, Part A3 — server-side output allowlist, enforced AFTER query
// execution, defence in depth on top of Part A2's input-side fix. Even though this
// function already builds each row by hand-picking named record fields (never
// spreading a raw DQL record), S1's actual exploit worked by corrupting the VALUE
// behind one of those already-picked field names (queryText) via injected DQL — not by
// smuggling in a new field name. Re-asserting the exact real output shape here, one
// explicit field at a time, means the response can never carry more than these named
// fields regardless of what any future query-construction bug might produce upstream.
function toAllowedOutputRow(row: EnrichedInventoryRow): EnrichedInventoryRow {
  return {
    timestamp: row.timestamp,
    dataTable: row.dataTable,
    // Security Fix Prompt S2, Part B (Security_Findings.md, S-06): masked at the API
    // boundary. Independent of `filterUserEmail` above (an input used to build the
    // server-side DQL filter, not derived from this output) — filtering by a real,
    // exact user still works identically; only the returned label changes.
    userEmail: maskEmail(row.userEmail),
    applicationContext: row.applicationContext,
    appType: row.appType,
    documentId: row.documentId,
    scannedGiB: row.scannedGiB,
    scannedIncludedGiB: row.scannedIncludedGiB,
    billedGiB: row.billedGiB,
    billedUsd: row.billedUsd,
    queryText: row.queryText,
    realQueryCandidates: row.realQueryCandidates,
    realQueryStatus: row.realQueryStatus,
  };
}

export default async function (
  payload: unknown = undefined
): Promise<EnrichedInventoryRow[] | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  // Security Fix Prompt S2, Part A2: raw `filterDql` is no longer accepted at all —
  // resolveFilterClauses/buildInventoryFilterDql (api/lib/inventoryFilterContract.ts)
  // replace it with a structured, allowlisted {field, operator, value} contract.
  // Malformed input throws immediately (InventoryFilterError), before any DQL runs.
  const filterClauses = resolveFilterClauses(payload);
  const filterUserEmail = resolveFilterUserEmail(payload);
  const filterAppContext = resolveFilterAppContext(payload);

  // Real fix for the appContext visibility gap (see resolveFilterAppContext's own
  // comment): routed here FIRST, same priority as the proven `user` fast path, and only
  // for an EXACT single appContext clause (the UI-side filter lib enforces this via its
  // own matching single-clause extractor, same pattern already used for `user`) — a
  // compound filter that merely INCLUDES an appContext clause still falls through to
  // the general path below, unchanged.
  if (filterAppContext) {
    const rows = await runAppContextFastPath(filterAppContext, resolveTimeRange(payload));
    return rows.map(toAllowedOutputRow);
  }

  let query: string;
  let mapRecord: (record: Record<string, unknown>) => BareEnrichedInventoryRow;
  if (filterUserEmail) {
    query = buildUserFastPathQuery(filterUserEmail);
    mapRecord = mapDefaultRecord;
  } else if (filterClauses.length > 0) {
    query = buildFilteredQuery(filterClauses);
    mapRecord = mapDefaultRecord;
  } else {
    query = buildDefaultQuery();
    mapRecord = mapDefaultRecord;
  }

  const [result, rateCard] = await Promise.all([runDqlWithRetry(query, resolveTimeRange(payload)), resolveRateCard()]);
  const rows = result.records.map((record) => mapRecord(record as Record<string, unknown>));
  const rates = typeRatesOf(rateCard);

  const resolutions = await Promise.all(
    rows.map((row) => resolveRealQueryText(row.documentId ? [row.documentId] : [], row.queryText))
  );

  return rows.map((row, index) =>
    toAllowedOutputRow({
      ...row,
      billedUsd: row.billedGiB * queryRateForEventType(rates, row.billingEventType),
      realQueryCandidates: resolutions[index].candidates,
      realQueryStatus: resolutions[index].status,
    })
  );
}
