// R7b — the data behind the Queries tab's one consolidated table: every billed query in the
// window, with its real billed cost and its asset. Pure logic (no SDK calls): the DQL text,
// the chunk plan, the asset mapping and the row merge. api/queriesBilled.function.ts runs it.
//
// Billing first. The population is exactly the Overview Query KPI's (and the Attribution
// table's): every deduplicated query billing event whose own timestamp is in the window
// (BILLED_QUERY_EVENTS_DQL). Nothing is estimated: billed bytes come from the billing event,
// and the cost is those bytes at the Query rate of the event's own data type (`event.type`
// prefix, api/lib/typeRates.ts). Every billing event lands in exactly one row, whether or not
// its query text or its asset can be found, so the rows always sum to the KPI.
//
// Asset: from the billing event's own client fields.
// - Notebook / Dashboard attribution (ATTRIBUTION_FIELD_DQL): the document parsed from
//   client.source exactly as api/lib/documentCostCensus.ts does (canonicalizeDocumentId +
//   isRealDocumentId). Without a real document id the event belongs to that attribution's
//   "document residual" (the id assetWorkspaceSummary uses for its disclosed residual line).
// - R7b-1b (2026-10-30, user): every other event gets one of four types, by the rule the
//   execution's own `query_pool` confirms (measured live, test tenant, 14 and 30 days: the
//   pool is API exactly when the billing event has neither an application nor an internal
//   service context):
//   - Davis Anomaly Detector: the census's detector key (one asset, D1); the detector's
//     settings object id (`dt.task.id` in client.client_context) is kept as `objectId`;
//   - Workflow: the census's workflow key, or any event with client.workflow_context (an
//     SRG validation run by a workflow; pool AUTOMATION). One asset (D1); the workflow id
//     is kept as `objectId`;
//   - Query API / Integration: no application and no service context (pool API): split by
//     integration identity (resolveIntegrationIdentity) as the census; each execution is
//     then matched to the API gateway call that started it, and goes to that call's platform
//     token or OAuth client when exactly one credential matches (see "API callers" below);
//   - App: everything else (pools INTERNAL_APPLICATION, APPLICATION, OTHER, and the classic
//     dashboard log tile): the app is the census key, the internal service context else
//     client.application_context (as Prioritise and the Attribution table name it), so a Davis
//     analyzer or the MCP gateway run inside an app is named by the service that ran it
//     (e.g. dt.mcp.gateway), the same name in every tab.
//   The census itself (classifyAssetType, classKeyForContext) is unchanged; rows whose app
//   differs from their census key are listed in the R7b-1b reconciliation.
//
// Query text: billing events carry no query text, so each billing event's query_id is looked
// up in dt.system.query_executions (the masked `query_string` and the `table` read). Measured
// live (test tenant): a single window-wide lookup fails with LOOKUP_COMMAND_TABLE_SIZE above ~14
// days of executions, so the window is cut into chunks by billing-event timestamp. A chunk is
// a partition of the billing events (exact totals by construction); its lookup reads the
// executions that started in [chunk.from − EXECUTION_LOOKBACK_MS, chunk.to). A chunk the
// lookup still cannot hold is split in two, down to MIN_CHUNK_MS; a minimum chunk that still
// fails is priced without its text (`queryText: null`), never dropped.
//
// R7b-1b: list rows carry the first QUERY_TEXT_PREVIEW_CHARS characters of the text and one
// sample query_id (`textKey`); api/queryTextByKey.function.ts re-reads that execution's full
// text and its real-query candidates (buildTextByIdsQuery: the same classification, one id).

import {
  BILLED_QUERY_EVENTS_DQL,
  ATTRIBUTION_FIELD_DQL,
  RESOLVED_APP_CONTEXT_FIELD_DQL,
  DAVIS_CLASS_KEY,
  WORKFLOW_CLASS_KEY,
  classKeyForBillingGroup,
  isDocumentAttribution,
} from "./contextCostCensus";
import { DATA_TYPE_FIELD_DQL, dataTypeOfLabel, queryRateFor, type DataTypeLabel, type TypeRates } from "./typeRates";
import { canonicalizeDocumentId, isRealDocumentId } from "./documentId";
import { UNATTRIBUTED_QUERY_API_LABEL } from "./integrationIdentity";
import { maskEmail } from "./maskEmail";
import { InvalidInputError } from "./inputValidation";
import { isSettingsObjectId, isWorkflowId, matchSourceQueries, type LoadedSource, type QueryTextResolution, type SourceRef } from "./querySources";

const HOUR_MS = 60 * 60 * 1000;
const GIB = 1073741824;

/** Default chunk length: one day of billing events (measured live: a heavy day of billed
 * queries and their execution rows fits one lookup; three such days do not). */
export const CHUNK_MS = 24 * HOUR_MS;
/** Long windows use longer chunks so a request never issues more than this many chunk queries
 * up front (a chunk that is then too large for its lookup is split, see MIN_CHUNK_MS). */
export const MAX_CHUNKS = 32;
/** A chunk is never split below 15 minutes; such a chunk is priced without query text. */
export const MIN_CHUNK_MS = 15 * 60 * 1000;
/** How far before a chunk its executions are read. A billing event is written when its query
 * finishes, and an execution's timestamp is its start (live: the longest gap at 14 days is
 * 185 s), so one hour leaves a wide margin; a later billing event only loses its text. */
export const EXECUTION_LOOKBACK_MS = HOUR_MS;
/** maxResultRecords of every chunk query (Grail's default is 1,000). A chunk that reaches it
 * is split; a minimum chunk that still reaches it makes the response `truncated`. */
export const RESULT_LIMIT = 100_000;

export const DOCUMENT_RESIDUAL_PREFIX = "document-residual:";
export const NOT_ATTRIBUTABLE_PREFIX = "not-attributable:";

export interface Chunk {
  fromMs: number;
  toMs: number;
}

/** The chunks of [fromMs, toMs): CHUNK_MS each (longer for windows over MAX_CHUNKS days),
 * contiguous, the last one clipped to toMs. An empty window has no chunk. */
export function planChunks(fromMs: number, toMs: number): Chunk[] {
  const span = toMs - fromMs;
  if (!(span > 0)) return [];
  const size = Math.max(CHUNK_MS, Math.ceil(span / MAX_CHUNKS));
  const chunks: Chunk[] = [];
  for (let start = fromMs; start < toMs; start += size) chunks.push({ fromMs: start, toMs: Math.min(toMs, start + size) });
  return chunks;
}

/** The two halves of a chunk, or null when a half would be shorter than MIN_CHUNK_MS. */
export function splitChunk(chunk: Chunk): [Chunk, Chunk] | null {
  const span = chunk.toMs - chunk.fromMs;
  if (span / 2 < MIN_CHUNK_MS) return null;
  const middle = chunk.fromMs + Math.floor(span / 2);
  return [
    { fromMs: chunk.fromMs, toMs: middle },
    { fromMs: middle, toMs: chunk.toMs },
  ];
}

export function isoOf(ms: number): string {
  return new Date(ms).toISOString();
}

// Per query_id first (one billing event per execution and data type; the client fields are the
// execution's own), so the lookup joins one row per execution. client.client_context is kept
// only when the event has neither a service nor an app context (the "API" attribution, whose
// integration identity depends on it) or a detector context (its `dt.task.id` names the
// detector), and client.source only for the two document apps: every other value of those
// fields is per-component noise that would only multiply the groups.
// The second summarize gives one row per query text × table × data type × asset context ×
// workflow × user, with one sample query_id (the row's `textKey`); the shared attribution /
// context fragments then run on those few rows. A Query API execution (no service and no app
// context: query_pool API, a CLI / MCP / SDK tool or a script calling the gateway outside
// any app) keeps its own row (`apiQueryId`), with its start (billing query_start) and end
// (execution query_end), so that it can be matched to the API gateway call that started it
// (see "API callers"); the merge then folds those rows back into the grain.
/** The per-query_id client fields (first summarize), shared with buildTextByIdsQuery. */
export const PER_QUERY_CLIENT_FIELDS_DQL = `client.application_context = takeFirst(client.application_context),
    client.internal_service_context = takeFirst(client.internal_service_context),
    client.client_context = takeFirst(if((isNull(client.internal_service_context) and isNull(client.application_context)) or contains(client.internal_service_context, "detector"), client.client_context)),
    client.source = takeFirst(if(client.application_context == "dynatrace.notebooks" or client.application_context == "dynatrace.dashboards", client.source)),
    client.workflow_context = takeFirst(client.workflow_context),
    user.email = takeFirst(user.email),
    user.id = takeFirst(user.id),
    queryStart = takeFirst(if(isNull(client.internal_service_context) and isNull(client.application_context), query_start))`;

/** The classification fragments and output fields shared by both queries. */
const CLASSIFY_DQL = `| ${ATTRIBUTION_FIELD_DQL}
| ${RESOLVED_APP_CONTEXT_FIELD_DQL}
| fieldsAdd apiClientContext = if(attribution == "API", client.client_context)
| parse client.source, "LD '/ui/' LD:app_type '/' STRING:document_id"`;

const ASSET_FIELDS = "attribution, resolvedAppContext, apiClientContext, client.application_context, client.internal_service_context, client.client_context, client.workflow_context, app_type, document_id";

/** One chunk's query. Its billing window is the request's default timeframe (the chunk); the
 * lookup reads the executions that started in [executionsFrom, executionsTo). `withText`
 * false drops the lookup (the fallback for a minimum chunk the lookup cannot hold). */
export function buildChunkQuery(executionsFrom: string, executionsTo: string, withText = true): string {
  const lookup = withText
    ? `
| lookup [
    fetch dt.system.query_executions, from: toTimestamp("${executionsFrom}"), to: toTimestamp("${executionsTo}")
    | filter scanned_bytes.on_demand > 0
    | summarize {queryText = takeFirst(query_string), dataTable = takeFirst(table), queryEnd = takeFirst(query_end)}, by: {query_id}
  ], sourceField: query_id, lookupField: query_id, prefix: "exec."`
    : "";
  const textKeys = withText ? "exec.queryText, exec.dataTable, " : "";
  const textFields = withText ? "queryText = exec.queryText, dataTable = exec.dataTable, " : "";
  // Without the lookup there is no execution end, so no API call can be matched.
  const apiEnd = withText ? ", apiEnd = max(exec.queryEnd)" : "";
  const apiEndField = withText ? ", apiEnd" : "";
  return `${BILLED_QUERY_EVENTS_DQL}
| ${DATA_TYPE_FIELD_DQL}
| summarize {billedBytes = sum(toDouble(billed_bytes)),
    ${PER_QUERY_CLIENT_FIELDS_DQL}},
    by: {query_id, dataType}${lookup}
| summarize {executions = count(), billedBytes = sum(billedBytes), sampleQueryId = takeFirst(query_id), apiStart = min(queryStart)${apiEnd}},
    by: {${textKeys}dataType, client.application_context, client.internal_service_context, client.client_context, client.source, client.workflow_context, user.email, user.id,
      apiQueryId = if(isNull(client.internal_service_context) and isNull(client.application_context), query_id)}
${CLASSIFY_DQL}
| fields ${textFields}dataType, ${ASSET_FIELDS}, user.email, user.id, executions, billedBytes, sampleQueryId, apiQueryId, apiStart${apiEndField}`;
}

/** At most this many keys per api/queryTextByKey call. */
export const MAX_TEXT_KEYS = 25;

const QUERY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A row's textKey is one of its executions' query_id (a lowercase UUID: every billed query id
 * of 30 days measured live). Only such a value is ever put in DQL. */
export function isTextKey(value: unknown): value is string {
  return typeof value === "string" && QUERY_ID.test(value);
}

/** The distinct keys of an api/queryTextByKey payload (`keys: string[]`, or one `key`), in
 * order; throws InvalidInputError (an INVALID_INPUT response, R10 bug #25) when any is not a
 * textKey or there are more than MAX_TEXT_KEYS. */
export function textKeysOf(payload: unknown): string[] {
  const raw = payload && typeof payload === "object" ? (payload as { keys?: unknown; key?: unknown }) : {};
  const list: unknown[] = Array.isArray(raw.keys) ? raw.keys : raw.key !== undefined ? [raw.key] : [];
  if (!list.every(isTextKey)) throw new InvalidInputError("Invalid textKey: expected a query_id from api/queriesBilled.");
  const keys = Array.from(new Set(list));
  if (keys.length > MAX_TEXT_KEYS) throw new InvalidInputError(`Too many textKeys: at most ${MAX_TEXT_KEYS} per call.`);
  return keys;
}

/** The billing events and executions of a few query ids (api/queryTextByKey): the same
 * per-query client fields and classification as a chunk, one record per query id, with the
 * full executed text. Throws on an id that is not a textKey (never interpolated). */
export function buildTextByIdsQuery(queryIds: readonly string[], executionsFrom: string, executionsTo: string): string {
  if (queryIds.length === 0 || !queryIds.every(isTextKey)) throw new Error("Invalid textKey.");
  const ids = queryIds.map((id) => `"${id}"`).join(", ");
  return `fetch dt.system.events
| filter event.kind == "BILLING_USAGE_EVENT"
| filter matchesValue(event.type, "*Query*")
| filter in(query_id, {${ids}})
| dedup event.id
| summarize {${PER_QUERY_CLIENT_FIELDS_DQL}},
    by: {query_id}
| lookup [
    fetch dt.system.query_executions, from: toTimestamp("${executionsFrom}"), to: toTimestamp("${executionsTo}")
    | filter in(query_id, {${ids}})
    | summarize {queryText = takeFirst(query_string), dataTable = takeFirst(table), queryEnd = takeFirst(query_end)}, by: {query_id}
  ], sourceField: query_id, lookupField: query_id, prefix: "exec."
| fieldsAdd queryText = exec.queryText, dataTable = exec.dataTable, apiStart = queryStart, apiEnd = exec.queryEnd
${CLASSIFY_DQL}
| fields query_id, queryText, dataTable, ${ASSET_FIELDS}, user.id, apiStart, apiEnd`;
}

// ---------------------------------------------------------------------------------------
// Asset mapping.

export type QueryAssetType = "Dashboard" | "Notebook" | "Davis Anomaly Detector" | "Workflow" | "App" | "Query API / Integration";

export interface QueryAsset {
  /** The id the UI uses for the asset everywhere (Asset Workspace / Prioritise / Queries):
   * the canonical document id, "not-attributable:" + sourceContext, or, for Notebook /
   * Dashboard billing with no real document id, "document-residual:" + the attribution. */
  assetId: string;
  assetType: QueryAssetType;
  /** The asset key of a non-document asset: the census key for Davis / Workflow / Query
   * API, the resolved app for an App; "" for a document or a document residual. */
  sourceContext: string;
  /** Canonical document id; "" when the asset is not a document. */
  documentId: string;
  /** The app type parsed from client.source ("dashboard", "notebook", …); "" when none. */
  appType: string;
  /** The billing event's resolved context (internal service context, else application
   * context, else "workflow / query API / other"), as the census and the inventory read it. */
  appContext: string;
  /** Dashboard / notebook link (the UI's buildDocumentDeepLink rule); null otherwise. */
  deepLink: string | null;
  /** True when the billing event carries no asset: Notebook / Dashboard billing with no real
   * document id, or Query API billing with no client context (the unattributed remainder). */
  unattributed: boolean;
  /** The workflow id (Workflow) or the detector's settings object id (Davis Anomaly
   * Detector) behind the clubbed asset; "" when none. Part of the row grain. */
  objectId: string;
}

/** api/assetWorkspaceSummary.function.ts `classifyAssetType` for a non-document asset key
 * (mirrored, not imported: that module pulls in every finding function). The census's own
 * type of a key; the reconciliation maps Queries rows back to it. */
export function assetTypeForContextKey(sourceContext: string): QueryAssetType {
  const ctx = sourceContext.toLowerCase();
  if (ctx.includes("detector")) return "Davis Anomaly Detector";
  if (ctx.includes("automation")) return "Workflow";
  return "Query API / Integration";
}

/** ui/app/lib/deepLink.ts `buildDocumentDeepLink`, with the environment URL passed in. */
export function documentDeepLink(environmentUrl: string, appType: string, documentId: string): string | null {
  if (!environmentUrl || !documentId || (appType !== "dashboard" && appType !== "notebook")) return null;
  const appId = appType === "notebook" ? "dynatrace.notebooks" : "dynatrace.dashboards";
  return `${environmentUrl.replace(/\/+$/, "")}/ui/apps/${appId}/${appType}/${documentId}`;
}

function str(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function num(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}

/** The Davis task group whose `dt.task.id` is a builtin:davis.anomaly-detectors object id. */
export const DAVIS_DETECTOR_TASK_GROUP = "builtin:davis.anomaly-detectors";

/** The anomaly detector's settings object id from a detector event's client.client_context
 * (`{"dt.task.group":"builtin:davis.anomaly-detectors","dt.task.id":"…",…}`); "" otherwise. */
export function detectorObjectIdOf(clientContext: string): string {
  if (!clientContext.startsWith("{")) return "";
  try {
    const parsed: unknown = JSON.parse(clientContext);
    if (typeof parsed !== "object" || parsed === null) return "";
    const fields = parsed as Record<string, unknown>;
    const id = fields["dt.task.id"];
    return fields["dt.task.group"] === DAVIS_DETECTOR_TASK_GROUP && typeof id === "string" && isSettingsObjectId(id) ? id : "";
  } catch {
    return "";
  }
}

/** Fallback app name of an App record (only when the census key is empty): the application
 * context, else the internal service context. The name normally comes from the census key. */
export function appNameOf(record: Record<string, unknown>): string {
  return str(record["client.application_context"]) || str(record["client.internal_service_context"]) || str(record["resolvedAppContext"]);
}

function contextAsset(
  assetType: QueryAssetType,
  sourceContext: string,
  appContext: string,
  objectId = "",
  unattributed = false
): QueryAsset {
  return {
    assetId: `${NOT_ATTRIBUTABLE_PREFIX}${sourceContext}`,
    assetType,
    sourceContext,
    documentId: "",
    appType: "",
    appContext,
    deepLink: null,
    unattributed,
    objectId,
  };
}

/** The asset of one chunk record (see the header). */
export function assetOfRecord(record: Record<string, unknown>, environmentUrl: string): QueryAsset {
  const attribution = str(record["attribution"]);
  const appContext = str(record["resolvedAppContext"]);
  const rawAppType = str(record["app_type"]);
  if (isDocumentAttribution(attribution)) {
    const documentId = canonicalizeDocumentId(str(record["document_id"]));
    if (documentId && isRealDocumentId(documentId, rawAppType)) {
      return {
        assetId: documentId,
        assetType: rawAppType === "notebook" ? "Notebook" : "Dashboard",
        sourceContext: "",
        documentId,
        appType: rawAppType,
        appContext,
        deepLink: documentDeepLink(environmentUrl, rawAppType, documentId),
        unattributed: false,
        objectId: "",
      };
    }
    return {
      assetId: `${DOCUMENT_RESIDUAL_PREFIX}${attribution}`,
      assetType: attribution,
      sourceContext: "",
      documentId: "",
      appType: rawAppType,
      appContext,
      deepLink: null,
      unattributed: true,
      objectId: "",
    };
  }
  const censusKey = classKeyForBillingGroup(record) ?? "";
  const workflowId = str(record["client.workflow_context"]);
  if (censusKey === DAVIS_CLASS_KEY) {
    return contextAsset("Davis Anomaly Detector", DAVIS_CLASS_KEY, appContext, detectorObjectIdOf(str(record["client.client_context"])));
  }
  if (censusKey === WORKFLOW_CLASS_KEY || workflowId) {
    return contextAsset("Workflow", WORKFLOW_CLASS_KEY, appContext, isWorkflowId(workflowId) ? workflowId : "");
  }
  if (attribution === "API") {
    return contextAsset("Query API / Integration", censusKey, appContext, "", censusKey === UNATTRIBUTED_QUERY_API_LABEL);
  }
  // The App is named by the census key (the resolved context: service context first, as
  // Prioritise and the Attribution table do), so an asset has one name in every tab.
  return contextAsset("App", censusKey || appNameOf(record), appContext);
}

/** Where a row's real query text is stored, or null when nothing is stored (App, Query
 * API, a document residual, a workflow or detector event without its id). */
export function sourceRefOf(asset: QueryAsset): SourceRef | null {
  if (asset.assetType === "Dashboard" && asset.documentId) return { kind: "dashboard_tile", id: asset.documentId };
  if (asset.assetType === "Notebook" && asset.documentId) return { kind: "notebook_section", id: asset.documentId };
  if (asset.assetType === "Workflow" && asset.objectId) return { kind: "workflow_task", id: asset.objectId };
  if (asset.assetType === "Davis Anomaly Detector" && asset.objectId) return { kind: "anomaly_detector", id: asset.objectId };
  return null;
}

/** The real query text of one row (api/lib/querySources.ts). `queryText` is the full
 * executed text; `sources` fetches each source object once per call. */
export async function resolveRowQueryText(
  sources: { get(ref: SourceRef): Promise<LoadedSource> },
  asset: QueryAsset,
  queryText: string | null
): Promise<QueryTextResolution> {
  if (queryText === null) return { status: "not_applicable", candidates: [] };
  if (asset.assetType === "App" || asset.assetType === "Query API / Integration") return { status: "executed_text", candidates: [] };
  const ref = sourceRefOf(asset);
  if (!ref) return { status: "not_applicable", candidates: [] };
  const loaded = await sources.get(ref);
  if (!loaded.accessible) return { status: "inaccessible", candidates: [] };
  return matchSourceQueries(ref.kind, loaded.queries, queryText);
}

// ---------------------------------------------------------------------------------------
// Row merge.

/** One merged row before pricing. Kept server-side: `rawUser` / `rawUserId` are never returned. */
export interface MergedQueryRow {
  asset: QueryAsset;
  queryText: string | null;
  table: string | null;
  dataType: DataTypeLabel;
  rawUser: string;
  /** The billing event's user.id (joins the API caller credentials). */
  rawUserId: string;
  executions: number;
  billedBytes: number;
  /** One execution of the row (its query_id): the row's textKey. The smallest seen, so it
   * does not depend on the order chunks land in. */
  sampleQueryId: string;
  /** Only on a Query API execution's own row (before reattributeApiCallers): its query_id,
   * start and end, to match the API gateway call that started it. */
  apiCall?: ApiExecution;
}

/** One Query API execution: its query_id and when it ran (epoch ms; null when unknown, e.g. a
 * chunk priced without its execution lookup). */
export interface ApiExecution {
  queryId: string;
  startMs: number | null;
  endMs: number | null;
}

const DATA_TYPE_LABELS: readonly DataTypeLabel[] = ["Logs", "Events", "Traces", "Metrics", "Other"];

function dataTypeLabelOf(value: unknown): DataTypeLabel {
  const label = str(value);
  return (DATA_TYPE_LABELS as readonly string[]).includes(label) ? (label as DataTypeLabel) : "Other";
}

function nullableStr(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** Epoch ms of a Grail timestamp: an ISO string with up to nanosecond digits
 * ("2026-10-25T16:13:53.770196636Z"), or epoch milliseconds as a number or numeric string
 * (query_executions.query_end). null when absent or unparseable. */
export function timestampMs(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !value) return null;
  if (/^\d+(\.\d+)?$/.test(value)) return Number(value);
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?Z$/.exec(value);
  if (!match) return null;
  const seconds = Date.parse(`${match[1]}Z`);
  if (Number.isNaN(seconds)) return null;
  const fraction = match[2] ?? "";
  return seconds + (fraction ? Number(`0.${fraction}`) * 1000 : 0);
}

/** The API execution of a record, when it is a Query API execution (no service and no app
 * context) the chunk kept on its own row. */
function apiExecutionOf(record: Record<string, unknown>, asset: QueryAsset): ApiExecution | undefined {
  const queryId = str(record["apiQueryId"]);
  if (!queryId || asset.assetType !== "Query API / Integration") return undefined;
  return { queryId, startMs: timestampMs(record["apiStart"]), endMs: timestampMs(record["apiEnd"]) };
}

/** Folds chunk records into rows at the response grain: asset × workflow / detector ×
 * resolved context × user × data type × table × query text. The same query in several
 * chunks, several raw contexts of one asset (e.g. every dtctl version, every app that ran a
 * Davis analyzer) and both spellings of one document id become one row. */
export class QueryRowMerger {
  private readonly rows = new Map<string, MergedQueryRow>();

  constructor(private readonly environmentUrl: string) {}

  add(records: readonly Record<string, unknown>[]): MergedQueryRow[] {
    const added: MergedQueryRow[] = [];
    for (const record of records) {
      const asset = assetOfRecord(record, this.environmentUrl);
      const queryText = nullableStr(record["queryText"]);
      const table = nullableStr(record["dataTable"]);
      const dataType = dataTypeLabelOf(record["dataType"]);
      const rawUser = str(record["user.email"]);
      const apiCall = apiExecutionOf(record, asset);
      const key = JSON.stringify([asset.assetId, asset.objectId, asset.appContext, rawUser, dataType, table, queryText, apiCall?.queryId ?? null]);
      const sampleQueryId = str(record["sampleQueryId"]);
      let row = this.rows.get(key);
      if (!row) {
        row = { asset, queryText, table, dataType, rawUser, rawUserId: str(record["user.id"]), executions: 0, billedBytes: 0, sampleQueryId, ...(apiCall ? { apiCall } : {}) };
        this.rows.set(key, row);
        added.push(row);
      } else if (sampleQueryId && (!row.sampleQueryId || sampleQueryId < row.sampleQueryId)) {
        row.sampleQueryId = sampleQueryId;
      }
      row.executions += num(record["executions"]);
      row.billedBytes += num(record["billedBytes"]);
    }
    return added;
  }

  values(): MergedQueryRow[] {
    return Array.from(this.rows.values());
  }
}

// ---------------------------------------------------------------------------------------
// API callers (R7b-1b, matched per call). A Query API execution (no application and no
// service context: query_pool API) was started by a credential, and the platform's API
// gateway audits every call: an AUDIT_EVENT (provider API_GATEWAY) per POST
// /platform/storage/query/v1/query:execute, with the caller's user.id, authentication.type /
// grant and the platform token's or OAuth client's public id, but no query_id. So each such
// execution is matched to the calls of the SAME user, outside any app (dt.app.id null), that
// were in flight while it ran: audit timestamp in
// [query_start − API_CALL_BEFORE_START_MS, query_end + API_CALL_AFTER_END_MS].
// Measured live (test tenant; fixed 30d and live 14d windows, executions with no client
// identity): the audit timestamp is 6.8 ms to 4.9 s after query_start (p50 14 ms, p99
// 103 ms), never before it, and always inside that window; every execution had calls of
// exactly one credential in it. Exactly one credential that is a platform token or an OAuth
// client (client credentials) → that credential is the asset (user: "split by token"), also
// for an execution whose client context names a tool (dtctl, MCP server), which stays
// visible as `appContext`. Calls of two or more credentials (ambiguous), none (unmatched), or
// only an OAuth sign-in as the user (authorization code) → the asset the execution already
// has (its tool, or "Unattributed query activity"); nothing is guessed. An execution with an
// app or service context (an AppEngine app, dashboard, notebook, workflow, Davis) is never
// matched. Only successful calls (200 / 202) count: a rejected call starts no query. A
// credential id is never returned whole (`maskCredentialId`). This replaces a per-user rule
// ("the user's only credential in the window"), which one extra token of the same user broke
// (bug #21).

/** A call may be audited this long before its query's recorded start (none seen; clock margin). */
export const API_CALL_BEFORE_START_MS = 250;
/** ... and this long after the query ended (a call returns once its query is done). */
export const API_CALL_AFTER_END_MS = 1000;

/** The API gateway's successful query:execute calls outside any app in [from, to), one record
 * per call. */
export function buildApiCallQuery(from: string, to: string): string {
  return `fetch dt.system.events, from: toTimestamp("${from}"), to: toTimestamp("${to}")
| filter event.kind == "AUDIT_EVENT" and event.provider == "API_GATEWAY"
| filter resource == "/platform/storage/query/v1/query:execute"
| filter isNull(dt.app.id) and in(event.outcome, {"200", "202"})
| fields timestamp, user.id, authentication.type, authentication.grant.type, authentication.token, authentication.client.id`;
}

/** "dt0s16.ABCDEFGH" → "dt0s16.…EFGH": the prefix and the last 4 characters of the public
 * id segment only (a value with a secret segment never shows it). */
export function maskCredentialId(id: string): string {
  const [prefix, publicId = ""] = id.split(".");
  const tail = (publicId || prefix).slice(-4);
  return publicId ? `${prefix}.…${tail}` : `…${tail}`;
}

/** The asset label of one audited credential; null for one that names no integration (an
 * OAuth sign-in as the user, a serverless call without an app id). */
export function apiCredentialLabel(record: Record<string, unknown>): string | null {
  const type = str(record["authentication.type"]);
  const grant = str(record["authentication.grant.type"]);
  const token = str(record["authentication.token"]);
  const client = str(record["authentication.client.id"]);
  if (type === "TOKEN" && token) return `Platform token ${maskCredentialId(token)}`;
  if (type === "OAUTH2" && grant === "CLIENT_CREDENTIALS" && client) return `OAuth client ${maskCredentialId(client)}`;
  return null;
}

export type ApiCallMatchStatus = "matched" | "ambiguous" | "unmatched";

export interface ApiCallMatch {
  status: ApiCallMatchStatus;
  /** The one matching credential's label; null unless matched, and null for a matched OAuth
   * sign-in as the user (no integration named). */
  label: string | null;
}

interface AuditedCall {
  atMs: number;
  credential: string;
  label: string | null;
}

/** The audited calls of a window, per user, in time order. */
export class ApiCallIndex {
  private readonly byUser = new Map<string, AuditedCall[]>();

  constructor(records: readonly Record<string, unknown>[]) {
    for (const record of records) {
      const userId = str(record["user.id"]);
      const atMs = timestampMs(record["timestamp"]);
      if (!userId || atMs === null) continue;
      const credential = JSON.stringify([
        str(record["authentication.type"]),
        str(record["authentication.grant.type"]),
        str(record["authentication.token"]),
        str(record["authentication.client.id"]),
      ]);
      const calls = this.byUser.get(userId) ?? [];
      calls.push({ atMs, credential, label: apiCredentialLabel(record) });
      this.byUser.set(userId, calls);
    }
    for (const calls of this.byUser.values()) calls.sort((a, b) => a.atMs - b.atMs);
  }

  /** The credential whose calls of `userId` were in flight while the execution ran. */
  match(userId: string, startMs: number | null, endMs: number | null): ApiCallMatch {
    const calls = this.byUser.get(userId);
    if (!calls || startMs === null || endMs === null) return { status: "unmatched", label: null };
    const from = startMs - API_CALL_BEFORE_START_MS;
    const to = Math.max(startMs, endMs) + API_CALL_AFTER_END_MS;
    let low = 0;
    let high = calls.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (calls[mid].atMs < from) low = mid + 1;
      else high = mid;
    }
    const found = new Map<string, string | null>();
    for (let i = low; i < calls.length && calls[i].atMs <= to; i++) found.set(calls[i].credential, calls[i].label);
    if (found.size === 0) return { status: "unmatched", label: null };
    if (found.size > 1) return { status: "ambiguous", label: null };
    return { status: "matched", label: Array.from(found.values())[0] };
  }
}

/** The asset of a Query API execution once matched to its call: the one credential's, when
 * it names a platform token or OAuth client ("split by token", user, 2026-10-30), keeping the
 * client tool the execution named (dtctl CLI, dynatrace-mcp-server, …) as its `appContext`;
 * otherwise (ambiguous, unmatched, an OAuth sign-in as the user) the asset it already has. */
export function apiCallAsset(asset: QueryAsset, match: ApiCallMatch): QueryAsset {
  if (asset.assetType !== "Query API / Integration" || !match.label) return asset;
  return contextAsset("Query API / Integration", match.label, asset.unattributed ? asset.appContext : asset.sourceContext);
}

/** Matches every Query API execution row to its call (`calls` null: the audit could not be
 * read in full, so nothing is matched) and folds the rows back into the grain (sample query
 * id: the smallest). Every other row passes through unchanged. */
export function reattributeApiCallers(rows: readonly MergedQueryRow[], calls: ApiCallIndex | null): MergedQueryRow[] {
  const merged = new Map<string, MergedQueryRow>();
  for (const { apiCall, ...row } of rows) {
    const match: ApiCallMatch = apiCall && calls ? calls.match(row.rawUserId, apiCall.startMs, apiCall.endMs) : { status: "unmatched", label: null };
    const asset = apiCall ? apiCallAsset(row.asset, match) : row.asset;
    const key = JSON.stringify([asset.assetId, asset.objectId, asset.appContext, row.rawUser, row.dataType, row.table, row.queryText]);
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, { ...row, asset });
      continue;
    }
    existing.executions += row.executions;
    existing.billedBytes += row.billedBytes;
    if (row.sampleQueryId && (!existing.sampleQueryId || row.sampleQueryId < existing.sampleQueryId)) existing.sampleQueryId = row.sampleQueryId;
  }
  return Array.from(merged.values());
}

// ---------------------------------------------------------------------------------------
// Pricing, keys and totals.

/** The Query rate of a row's data type ("Other", e.g. DEM query, keeps the Logs rate — the
 * same rule billedQueryCostDql and the Overview KPI apply per event). */
export function queryRateOfLabel(rates: TypeRates, dataType: DataTypeLabel): number {
  return queryRateFor(rates, dataTypeOfLabel(dataType));
}

/** cyrb53: a fast 53-bit string hash (public domain), hex. Only used to make row keys short. */
export function hash53(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

export interface PricedQueryRow {
  queryKey: string;
  queryText: string | null;
  sampleQueryId: string;
  asset: QueryAsset;
  table: string | null;
  dataType: DataTypeLabel;
  /** Masked (maskEmail), as every other function returns users. */
  user: string;
  executions: number;
  billedGiB: number;
  billedCost: number;
}

/** Prices, masks and keys the merged rows, sorted by billed cost (then GiB, executions, key).
 * The key hashes the row's visible grain (asset, context, masked user, data type, table,
 * full text, and the workflow / detector id when there is one) — never the raw user. Two rows whose users mask alike get "-2", "-3", … in the order
 * of their raw users, so a key is stable for the same data and never reveals the user. */
export function priceRows(rows: readonly MergedQueryRow[], rates: TypeRates): PricedQueryRow[] {
  const byKey = new Map<string, MergedQueryRow[]>();
  for (const row of rows) {
    const grain: unknown[] = [row.asset.assetId, row.asset.appContext, maskEmail(row.rawUser), row.dataType, row.table, row.queryText];
    if (row.asset.objectId) grain.push(row.asset.objectId);
    const visible = JSON.stringify(grain);
    const key = `q-${hash53(visible)}`;
    const list = byKey.get(key) ?? [];
    list.push(row);
    byKey.set(key, list);
  }
  const priced: PricedQueryRow[] = [];
  for (const [key, list] of byKey) {
    list.sort((a, b) => (a.rawUser < b.rawUser ? -1 : a.rawUser > b.rawUser ? 1 : 0));
    list.forEach((row, index) => {
      const billedGiB = row.billedBytes / GIB;
      priced.push({
        queryKey: index === 0 ? key : `${key}-${index + 1}`,
        queryText: row.queryText,
        sampleQueryId: row.sampleQueryId,
        asset: row.asset,
        table: row.table,
        dataType: row.dataType,
        user: maskEmail(row.rawUser),
        executions: row.executions,
        billedGiB,
        billedCost: billedGiB * queryRateOfLabel(rates, row.dataType),
      });
    });
  }
  return priced.sort(
    (a, b) =>
      b.billedCost - a.billedCost ||
      b.billedGiB - a.billedGiB ||
      b.executions - a.executions ||
      (a.queryKey < b.queryKey ? -1 : a.queryKey > b.queryKey ? 1 : 0)
  );
}

/** List rows carry at most this many characters of a query (`queryTextTruncated` says when
 * it was cut); api/queryTextByKey returns the full text. Measured (R7b-1, 30 days): the full
 * text was 53% of a 6.2 MB response; cut to 200 characters it is 1.1 MB. */
export const QUERY_TEXT_PREVIEW_CHARS = 200;

/** The first `maxChars` UTF-16 units of `text` (never splitting a surrogate pair), and
 * whether anything was cut. */
export function previewText(text: string, maxChars = QUERY_TEXT_PREVIEW_CHARS): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  let end = maxChars;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return { text: text.slice(0, end), truncated: true };
}

/** The most rows JSON (UTF-8 bytes) one response carries. Measured on the dev server: a
 * 100-day response of 27,442 rows (30.5 MB) crashed the function (HTTP 540) after its queries
 * had all succeeded, while 6.2 MB (5,777 rows, 30 days) returned. The deployed AppEngine
 * response limit was not verified here; this guard stays under 5 MB. Rows are cost-ordered,
 * so the cheapest ones are left out first; the totals always cover every row. */
export const RESPONSE_BYTE_BUDGET = 4_500_000;

/** The longest cost-ordered prefix of `rows` whose JSON fits `budgetBytes` (as array
 * elements: one comma between rows, plus the brackets). */
export function fitToByteBudget<T>(rows: readonly T[], budgetBytes: number): T[] {
  const encoder = new TextEncoder();
  let used = 2;
  let count = 0;
  for (const row of rows) {
    const size = encoder.encode(JSON.stringify(row)).length + (count > 0 ? 1 : 0);
    if (used + size > budgetBytes) break;
    used += size;
    count += 1;
  }
  return rows.slice(0, count);
}

/** The fields a roll-up reads and writes; QueriesBilledRow has them all. */
export interface RollableRow {
  queryKey: string;
  queryText: string | null;
  queryTextTruncated: boolean;
  textKey: string;
  realQueryStatus: string;
  assetId: string;
  objectId?: string;
  appContext: string;
  dataType: string;
  user: string;
  table: string | null;
  executions: number;
  billedGiB: number;
  billedCost: number;
  rolledUp?: boolean;
}

/** Folds the rows the response budget left out into one row per user × asset × data type, so a
 * user's (or asset's) billed cost is never missing from the list: the rows still add up to the
 * totals. A rolled-up row keeps the asset of its first (costliest) row, has no query text
 * (`rolledUp` is true, `queryText` says how many queries it stands for) and its textKey is
 * one of those queries' (never used to read text; the UI skips it). */
export function rollUpRows<R extends RollableRow>(dropped: readonly R[]): R[] {
  const groups = new Map<string, { first: R; count: number; executions: number; billedGiB: number; billedCost: number }>();
  for (const row of dropped) {
    const key = JSON.stringify([row.user, row.assetId, row.objectId ?? "", row.appContext, row.dataType]);
    const group = groups.get(key);
    if (group) {
      group.count += 1;
      group.executions += row.executions;
      group.billedGiB += row.billedGiB;
      group.billedCost += row.billedCost;
    } else {
      groups.set(key, { first: row, count: 1, executions: row.executions, billedGiB: row.billedGiB, billedCost: row.billedCost });
    }
  }
  return Array.from(groups.entries())
    .map(([key, g]) => ({
      ...g.first,
      queryKey: `r-${hash53(key)}`,
      queryText: `${g.count.toLocaleString("en-US")} smaller ${g.count === 1 ? "query" : "queries"}, combined (not listed one by one)`,
      queryTextTruncated: false,
      realQueryStatus: "not_applicable",
      realQueryCandidateCount: undefined,
      realQueryPreview: undefined,
      realQueryPreviewTruncated: undefined,
      table: null,
      executions: g.executions,
      billedGiB: g.billedGiB,
      billedCost: g.billedCost,
      rolledUp: true,
    }))
    .sort((a, b) => b.billedCost - a.billedCost || (a.queryKey < b.queryKey ? -1 : 1));
}

/** The costliest prefix of `rows` that fits `budgetBytes` together with the roll-up of the rest. */
export function fitWithRollup<R extends RollableRow>(rows: readonly R[], budgetBytes: number): R[] {
  let kept = fitToByteBudget(rows, budgetBytes);
  for (;;) {
    if (kept.length === rows.length) return kept;
    const rolled = rollUpRows(rows.slice(kept.length));
    const size = new TextEncoder().encode(JSON.stringify(rolled)).length;
    const keptSize = new TextEncoder().encode(JSON.stringify(kept)).length;
    if (keptSize + size <= budgetBytes || kept.length === 0) return [...kept, ...rolled];
    kept = kept.slice(0, Math.floor(kept.length * 0.95));
  }
}

export interface QueriesBilledTotals {
  rows: number;
  billedGiB: number;
  billedCost: number;
}

export function totalsOf(rows: readonly { billedGiB: number; billedCost: number }[]): QueriesBilledTotals {
  let billedGiB = 0;
  let billedCost = 0;
  for (const row of rows) {
    billedGiB += row.billedGiB;
    billedCost += row.billedCost;
  }
  return { rows: rows.length, billedGiB, billedCost };
}
