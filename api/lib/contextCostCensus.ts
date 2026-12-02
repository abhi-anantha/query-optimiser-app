import { isResultTruncated, resolveTimeRange, runDqlWithRetry, toNumber, toStr } from "./dql";
import { resolveRateCard } from "../rateCard";
import { billedQueryCostDql, typeRatesOf, type TypeRates } from "./typeRates";
import { resolveIntegrationIdentity, UNATTRIBUTED_QUERY_API_LABEL } from "./integrationIdentity";

// Q20-B — context cost census: the billed query cost of every non-document asset row on
// the Quadrant / Asset Workspace, measured with EXACTLY the billing population and
// classification the Attribution tab's "Actual billed cost by service and app" table
// uses (api/attributionBilledServiceAppBreakdown.function.ts), so that every Attribution
// row is covered on the Quadrant — as a bubble or as a disclosed row — and
// mapped + disclosed = the Attribution total, to the cent.
//
// One billing-first query (no query_id arrays, no joins): the deduplicated query billing
// events of the window, grouped by
// - `attribution` — the Attribution row (ATTRIBUTION_FIELD_DQL, shared with that table);
// - `resolvedAppContext` — the same context every finding type and the execution census
//   key non-document assets by;
// - `apiClientContext` — client.client_context, kept ONLY for the "API" attribution (no
//   service and no app context), whose integration identity depends on it.
// ~30 rows. Live (fixed 14d / 30d windows): per-attribution sums equal the Attribution
// table exactly. Unlike documentCostCensus.ts this deliberately has NO query_start rule:
// the Attribution table bills every event whose own timestamp is in the window, and this
// census must reconcile with it, not with the execution-window document census.
//
// Each group maps to one asset key (classKeyForContext). The Notebook / Dashboard
// attributions are NOT mapped to a key: those rows keep their per-document census cost,
// and the part of those attributions no census document accounts for is reported by the
// summary as a disclosed "document residual" line.

export const FALLBACK_APPLICATION_CONTEXT = "workflow / query API / other";

/** D1 — every Davis anomaly-detector context is one asset (one bubble), keyed by the
 * platform's own detector context so the asset id stays the one it has always been. */
export const DAVIS_CLASS_KEY = "dt.davis.anomaly-detector";
/** D1 — every automation / workflow context is one asset, keyed by the Workflows app's
 * own application context. */
export const WORKFLOW_CLASS_KEY = "dynatrace.automations";

/** Attribution rows that are priced per document instead of per context. */
export const DOCUMENT_ATTRIBUTIONS = ["Notebook", "Dashboard"] as const;
export type DocumentAttribution = (typeof DOCUMENT_ATTRIBUTIONS)[number];

export function isDocumentAttribution(attribution: string): attribution is DocumentAttribution {
  return (DOCUMENT_ATTRIBUTIONS as readonly string[]).includes(attribution);
}

/** The Attribution table's classification — moved here unchanged from that table's own
 * function (api/attributionBilledServiceAppBreakdown) so both read one definition. */
export const ATTRIBUTION_FIELD_DQL = `fieldsAdd attribution = if(client.application_context == "dynatrace.notebooks", "Notebook",
    else: if(client.application_context == "dynatrace.dashboards", "Dashboard",
    else: if(contains(client.internal_service_context, "anomaly-detector"), "Anomaly Detector",
    else: if(contains(client.internal_service_context, "mcp"), "MCP",
    else: if(contains(client.internal_service_context, "workflow") or contains(client.application_context, "workflow"), "Workflow",
    else: if(isNotNull(client.internal_service_context), replaceString(replaceString(client.internal_service_context, "dt.", ""), "dynatrace.", ""),
    else: if(isNotNull(client.application_context), replaceString(replaceString(client.application_context, "dt.", ""), "dynatrace.", ""),
    else: "API")))))))`;

/** The billing population the Attribution table counts: every deduplicated query billing
 * event whose timestamp is in the window (the window is the request's default timeframe). */
export const BILLED_QUERY_EVENTS_DQL = `fetch dt.system.events
| filter event.kind == "BILLING_USAGE_EVENT"
| filter matchesValue(event.type, "*Query*")
| dedup event.id`;

export const RESOLVED_APP_CONTEXT_FIELD_DQL = `fieldsAdd resolvedAppContext = if(isNotNull(client.internal_service_context), client.internal_service_context,
    else: if(isNotNull(client.application_context), client.application_context,
    else: "${FALLBACK_APPLICATION_CONTEXT}"))`;

export const CONTEXT_COST_CENSUS_QUERY = `${BILLED_QUERY_EVENTS_DQL}
| ${ATTRIBUTION_FIELD_DQL}
| ${RESOLVED_APP_CONTEXT_FIELD_DQL}
| fieldsAdd apiClientContext = if(attribution == "API", client.client_context)
| summarize {billedEventCount = count(), totalBilledBytes = sum(toDouble(billed_bytes))},
    by: {attribution, resolvedAppContext, apiClientContext}`;

/** R3: the census query as run — CONTEXT_COST_CENSUS_QUERY plus the billed cost, priced per
 * billing event at its own data type's Query rate (event.type, api/lib/typeRates.ts). Same
 * population, classification and grouping. */
export function buildContextCostCensusQuery(rates: TypeRates): string {
  return CONTEXT_COST_CENSUS_QUERY.replace(
    "totalBilledBytes = sum(toDouble(billed_bytes))}",
    `totalBilledBytes = sum(toDouble(billed_bytes)), totalBilledCostUsd = sum(${billedQueryCostDql(rates)})}`
  );
}

/** The asset key a non-document context belongs to — the one rule shared by the finding
 * rows (assetWorkspaceSummary.function.ts), the execution census
 * (integrationCostCensus.ts) and this billing census, so all three land on the same row:
 * - the fallback context (no service and no app context) splits by integration identity
 *   (`integrationIdentity`, already resolved from client.client_context), or the
 *   unattributed remainder when there is none;
 * - any detector context → the one Davis anomaly detectors asset (DAVIS_CLASS_KEY);
 * - any automation / workflow context → the one Workflows asset (WORKFLOW_CLASS_KEY);
 * - any other context is its own asset. */
export function classKeyForContext(resolvedAppContext: string, integrationIdentity: string): string {
  if (resolvedAppContext === FALLBACK_APPLICATION_CONTEXT) return integrationIdentity || UNATTRIBUTED_QUERY_API_LABEL;
  const ctx = resolvedAppContext.toLowerCase();
  if (ctx.includes("detector")) return DAVIS_CLASS_KEY;
  if (ctx.includes("automation") || ctx.includes("workflow")) return WORKFLOW_CLASS_KEY;
  return resolvedAppContext;
}

/** One census group's asset key — null for a document attribution (Notebook/Dashboard). */
export function classKeyForBillingGroup(record: Record<string, unknown>): string | null {
  const attribution = toStr(record?.["attribution"]);
  if (isDocumentAttribution(attribution)) return null;
  return classKeyForContext(toStr(record?.["resolvedAppContext"]), resolveIntegrationIdentity(toStr(record?.["apiClientContext"])));
}

export interface ContextCostCell {
  /** The Attribution row this cell belongs to. */
  attribution: string;
  /** The asset key it is priced on, or null for a document attribution. */
  classKey: string | null;
  billedBytes: number;
  /** R3: billed cost, priced per event at its data type's Query rate. */
  billedCostUsd: number;
  billedEventCount: number;
}

export interface ContextKeyCost {
  billedBytes: number;
  /** R3: billed cost, priced per event at its data type's Query rate. */
  billedCostUsd: number;
  billedEventCount: number;
  /** The Attribution row(s) this key's cost comes from. */
  attributions: string[];
}

export interface ContextCostCensus {
  /** Billed bytes per (attribution, asset key) — the reconciliation grain. */
  cells: ContextCostCell[];
  /** Billed bytes per non-document asset key. */
  byClassKey: Map<string, ContextKeyCost>;
  /** Billed bytes of the Notebook / Dashboard attributions. */
  documentBilledBytes: Record<DocumentAttribution, number>;
  /** R3: billed cost of the Notebook / Dashboard attributions. */
  documentBilledCostUsd: Record<DocumentAttribution, number>;
  /** Every billed byte of the window = the Attribution total. */
  totalBilledBytes: number;
  /** R3: every billed dollar of the window = the Attribution cost total. */
  totalBilledCostUsd: number;
  /** The Logs Query rate (pre-R3 single rate); used only for records without a priced cost. */
  queryRatePerGib: number;
}

export function bytesToUsd(bytes: number, queryRatePerGib: number): number {
  return (bytes / 1073741824) * queryRatePerGib;
}

/** A record's billed cost: the per-type priced sum from the query (R3), or — for a record
 * without it (pre-R3 shape) — its bytes at `queryRatePerGib`. */
function recordCostUsd(record: Record<string, unknown>, billedBytes: number, queryRatePerGib: number): number {
  const priced = record?.["totalBilledCostUsd"];
  if (priced !== undefined && priced !== null) return toNumber(priced);
  return bytesToUsd(billedBytes, queryRatePerGib);
}

/** Folds census records into cells and per-key / per-document totals. */
export function summariseContextCostRecords(
  records: Record<string, unknown>[],
  queryRatePerGib: number
): ContextCostCensus {
  const cellMap = new Map<string, ContextCostCell>();
  const byClassKey = new Map<string, ContextKeyCost>();
  const documentBilledBytes: Record<DocumentAttribution, number> = { Notebook: 0, Dashboard: 0 };
  const documentBilledCostUsd: Record<DocumentAttribution, number> = { Notebook: 0, Dashboard: 0 };
  let totalBilledBytes = 0;
  let totalBilledCostUsd = 0;
  for (const record of records) {
    const attribution = toStr(record?.["attribution"]);
    if (!attribution) continue;
    const billedBytes = toNumber(record?.["totalBilledBytes"]);
    const billedEventCount = toNumber(record?.["billedEventCount"]);
    const billedCostUsd = recordCostUsd(record, billedBytes, queryRatePerGib);
    const classKey = classKeyForBillingGroup(record);
    totalBilledBytes += billedBytes;
    totalBilledCostUsd += billedCostUsd;

    const cellId = `${attribution}\u0000${classKey ?? ""}`;
    const cell = cellMap.get(cellId) ?? { attribution, classKey, billedBytes: 0, billedCostUsd: 0, billedEventCount: 0 };
    cell.billedBytes += billedBytes;
    cell.billedCostUsd += billedCostUsd;
    cell.billedEventCount += billedEventCount;
    cellMap.set(cellId, cell);

    if (classKey === null) {
      documentBilledBytes[attribution as DocumentAttribution] += billedBytes;
      documentBilledCostUsd[attribution as DocumentAttribution] += billedCostUsd;
      continue;
    }
    const entry = byClassKey.get(classKey) ?? { billedBytes: 0, billedCostUsd: 0, billedEventCount: 0, attributions: [] };
    entry.billedBytes += billedBytes;
    entry.billedCostUsd += billedCostUsd;
    entry.billedEventCount += billedEventCount;
    if (!entry.attributions.includes(attribution)) entry.attributions.push(attribution);
    byClassKey.set(classKey, entry);
  }
  return {
    cells: Array.from(cellMap.values()),
    byClassKey,
    documentBilledBytes,
    documentBilledCostUsd,
    totalBilledBytes,
    totalBilledCostUsd,
    queryRatePerGib,
  };
}

/** Runs the context cost census for the selected timeframe. Rejects (after retry) on a
 * failed or truncated result — the caller degrades the affected rows to "incomplete";
 * a partial census is never presented as complete. */
export async function computeContextCostCensus(payload: unknown): Promise<ContextCostCensus> {
  const timeRange = resolveTimeRange(payload);
  const rateCard = await resolveRateCard();
  const result = await runDqlWithRetry(buildContextCostCensusQuery(typeRatesOf(rateCard)), timeRange, { maxResultRecords: 100_000 });
  if (isResultTruncated(result)) throw new Error("Context cost census result was truncated by Grail");
  return summariseContextCostRecords(result.records, rateCard.effectiveRates.queryRatePerGib);
}
