import { getEnvironmentUrl } from "@dynatrace-sdk/app-environment";
import type { QueryResult } from "@dynatrace-sdk/client-query";
import { DqlQueryError, isResultTruncated, resolveTimeRange, runDqlWithRetry, type TimeRange, timeframeInputFailure } from "./lib/dql";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { createConcurrencyLimiter } from "./lib/concurrency";
import { isCeilingFailure } from "./lib/adaptiveSlices";
import { createStageTimer, type CallDiagnostics } from "./lib/stageTimer";
import { resolveRateCard } from "./rateCard";
import { typeRatesOf, type DataTypeLabel } from "./lib/typeRates";
import { QuerySourceLoader, type QueryTextStatus } from "./lib/querySources";
import {
  ApiCallIndex,
  buildApiCallQuery,
  buildChunkQuery,
  EXECUTION_LOOKBACK_MS,
  isoOf,
  planChunks,
  previewText,
  priceRows,
  QueryRowMerger,
  QUERY_TEXT_PREVIEW_CHARS,
  reattributeApiCallers,
  resolveRowQueryText,
  RESPONSE_BYTE_BUDGET,
  RESULT_LIMIT,
  fitWithRollup,
  sourceRefOf,
  splitChunk,
  totalsOf,
  type Chunk,
  type QueriesBilledTotals,
  type QueryAssetType,
} from "./lib/queriesBilled";

// R7b — every billed query in the window, one row per query text × asset × user × data type
// × table, with its billed GiB and billed cost from the query billing events and its asset
// from the same events' client fields. See api/lib/queriesBilled.ts for the rules. No
// estimate, no scanned-GiB figure, no finding or quadrant data.
//
// Flow: the rate card, and one billing → executions lookup query per chunk of the window
// (at most CHUNK_CONCURRENCY in flight, retried on transient errors), all at once. A chunk
// whose lookup is too large, or whose result reaches RESULT_LIMIT, is split in two. As each
// chunk lands, the objects its rows' queries are stored in (dashboards, notebooks, workflows,
// anomaly detectors; api/lib/querySources.ts, each once, limited there) are fetched, so the
// matching at the end does not wait for them. The response keeps the costliest rows that fit
// RESPONSE_BYTE_BUDGET; the totals always cover every row.
//
// R7b-1b: rows carry a text preview (QUERY_TEXT_PREVIEW_CHARS) and the real-query status /
// count / preview only; api/queryTextByKey.function.ts serves the full text and candidates.

/** Chunk queries in flight at once (the same bound the document fetches use). */
const CHUNK_CONCURRENCY = 12;
const limitChunkQuery = createConcurrencyLimiter(CHUNK_CONCURRENCY);

export interface QueriesBilledRow {
  /** Stable key of the row (its visible grain, hashed; never the raw user). */
  queryKey: string;
  /** The first QUERY_TEXT_PREVIEW_CHARS (200) characters of the query as Grail records it
   * (string literals and comments masked to "*"); null when the billing event's execution was
   * not found (started more than an hour before its billing event, or a window piece the
   * lookup could not hold). */
  queryText: string | null;
  /** True when `queryText` was cut; api/queryTextByKey returns the full text. */
  queryTextTruncated: boolean;
  /** One execution of this row (a query_id): pass it to api/queryTextByKey, with the same
   * {from, to}, for the full text and the real-query candidates. */
  textKey: string;
  /** api/lib/querySources.ts: "resolved" / "probable_variable_match" (a dashboard tile,
   * notebook section, workflow task or anomaly detector query matches), "no_matching_tile"
   * (the source was read; nothing matches), "inaccessible" (the source could not be read),
   * "executed_text" (an App or Query API caller: the executed text is the query; nothing is
   * stored), "not_applicable" (no text, a document residual, or no workflow / detector id). */
  realQueryStatus: QueryTextStatus;
  /** Matching stored queries (the full list comes from api/queryTextByKey), with the first
   * one's stored text cut to 200 characters. Only on a row with a candidate (resolved /
   * probable_variable_match): absent means none, which keeps the 30-day list in budget. */
  realQueryCandidateCount?: number;
  realQueryPreview?: string;
  realQueryPreviewTruncated?: boolean;
  assetType: QueryAssetType;
  /** The canonical document id, "not-attributable:" + sourceContext, or
   * "document-residual:Notebook|Dashboard" (Notebook / Dashboard billing without a document). */
  assetId: string;
  /** Key of a non-document asset: the census key for Davis / Workflow / Query API (e.g.
   * "dt.davis.anomaly-detector", "dtctl CLI"), the resolved app for an App (e.g.
   * "dynatrace.logs"); "" otherwise. */
  sourceContext: string;
  /** The workflow id (Workflow) or the anomaly detector's settings object id (Davis); only
   * when known. */
  objectId?: string;
  documentId: string;
  appType: string;
  /** The billing event's resolved context (service context, else app context, else
   * "workflow / query API / other"). */
  appContext: string;
  deepLink: string | null;
  /** No asset context on the billing event (document residual, or unattributed Query API). */
  unattributed: boolean;
  /** Grail table the execution read (logs, spans, events, bizevents, …); null without text. */
  table: string | null;
  /** From the billing event type; prices the row. */
  dataType: DataTypeLabel;
  /** Masked (maskEmail). */
  user: string;
  /** Billed executions (query ids). */
  executions: number;
  billedGiB: number;
  /** billedGiB × the Query rate of `dataType` (resolved rate card). */
  billedCost: number;
  /** True on a row that combines the smaller queries the response budget left out (one per
   * user × asset × data type): no query text, no per-query detail. */
  rolledUp?: boolean;
}

export interface QueriesBilledResult {
  from: string;
  to: string;
  /** Cost-ordered (billed cost, then GiB, executions, key). Every row of the window unless
   * `truncatedBy` is "response". */
  rows: QueriesBilledRow[];
  /** Every billed query of the window, including rows the response budget left out:
   * equal to the Overview Query KPI unless `truncatedBy` is "grail". */
  totals: QueriesBilledTotals;
  /** rows.length < totals.rows, or a Grail result was cut short. */
  truncated: boolean;
  /** "response": the cheapest rows were left out to keep the response within
   * limit.maxResponseBytes (totals stay complete). "grail": a 15-minute chunk still reached
   * limit.maxResultRecords, so rows AND totals are an undercount. null: complete. */
  truncatedBy: "response" | "grail" | null;
  limit: {
    /** maxResultRecords of every Grail query this function runs (Grail's default is 1,000). */
    maxResultRecords: number;
    /** Budget of the rows JSON in UTF-8 bytes. */
    maxResponseBytes: number;
  };
  /** Where this call spent its time (stage names and milliseconds only); measurement for the
   * deployed app, where the same call has run several times slower than on the dev server. */
  diagnostics?: CallDiagnostics;
}

interface ChunkOutcome {
  /** A Grail result was cut short even at the smallest chunk. */
  truncated: boolean;
}

function isLookupTooLarge(err: unknown): boolean {
  if (err instanceof DqlQueryError && err.errorType === "LOOKUP_COMMAND_TABLE_SIZE") return true;
  const message = (err as { message?: unknown } | null)?.message;
  return typeof message === "string" && message.includes("LOOKUP_COMMAND_TABLE_SIZE");
}

async function queryChunk(chunk: Chunk, withText: boolean): Promise<QueryResult> {
  const timeRange: TimeRange = { from: isoOf(chunk.fromMs), to: isoOf(chunk.toMs) };
  const query = buildChunkQuery(isoOf(chunk.fromMs - EXECUTION_LOOKBACK_MS), isoOf(chunk.toMs), withText);
  return limitChunkQuery(() => runDqlWithRetry(query, timeRange, { maxResultRecords: RESULT_LIMIT, ceilingRetry: false }));
}

/** One chunk's records; splits on a too-large lookup or a truncated result (never inside the
 * limiter, so a waiting parent never holds a slot its halves need). */
async function runChunk(chunk: Chunk, onRecords: (records: Record<string, unknown>[]) => void): Promise<ChunkOutcome> {
  let result: QueryResult;
  try {
    result = await queryChunk(chunk, true);
  } catch (err) {
    // A chunk Grail dropped at its ~20 s ceiling is cut like one whose lookup is too large: halves finish.
    const ceiling = isCeilingFailure(err);
    if (!isLookupTooLarge(err) && !ceiling) throw err;
    const halves = splitChunk(chunk);
    if (halves) return mergeOutcomes(await Promise.all(halves.map((half) => runChunk(half, onRecords))));
    if (ceiling) throw err;
    // The smallest chunk still cannot hold its executions: price it without query text.
    result = await queryChunk(chunk, false);
  }
  if (isResultTruncated(result)) {
    const halves = splitChunk(chunk);
    if (halves) return mergeOutcomes(await Promise.all(halves.map((half) => runChunk(half, onRecords))));
  }
  onRecords(result.records);
  return { truncated: isResultTruncated(result) };
}

function mergeOutcomes(outcomes: ChunkOutcome[]): ChunkOutcome {
  return { truncated: outcomes.some((o) => o.truncated) };
}

/** Margin around the window for the audited calls of its executions (they started at most
 * EXECUTION_LOOKBACK_MS before `from` and ended before `to`). */
const API_CALL_WINDOW_MARGIN_MS = 60_000;

/** The window's audited API calls (api/lib/queriesBilled.ts "API callers"); null when the
 * audit cannot be read in full (failure, or a result cut at RESULT_LIMIT), which leaves every
 * unattributed execution unattributed, as the census has it: a missing call could make a
 * wrong match look unique. */
async function apiCalls(from: string, to: string): Promise<ApiCallIndex | null> {
  try {
    const query = buildApiCallQuery(
      isoOf(Date.parse(from) - EXECUTION_LOOKBACK_MS - API_CALL_WINDOW_MARGIN_MS),
      isoOf(Date.parse(to) + API_CALL_WINDOW_MARGIN_MS)
    );
    const result = await limitChunkQuery(() => runDqlWithRetry(query, { from, to }, { maxResultRecords: RESULT_LIMIT }));
    if (isResultTruncated(result)) return null;
    return new ApiCallIndex(result.records.filter((r): r is NonNullable<typeof r> => r !== null));
  } catch {
    return null;
  }
}

function environmentUrlOrEmpty(): string {
  try {
    return getEnvironmentUrl();
  } catch {
    return "";
  }
}

export default async function (payload: unknown = undefined): Promise<QueriesBilledResult | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const timer = createStageTimer();
  const { from, to } = resolveTimeRange(payload);
  const chunks = planChunks(Date.parse(from), Date.parse(to));
  const merger = new QueryRowMerger(environmentUrlOrEmpty());

  // Each source object is fetched as soon as a chunk names it (once per call).
  const sources = new QuerySourceLoader();
  const onRecords = (records: Record<string, unknown>[]) => {
    for (const row of merger.add(records)) {
      const ref = row.queryText !== null ? sourceRefOf(row.asset) : null;
      if (ref) void sources.get(ref);
    }
  };

  const [rateCard, callers, outcomes] = await Promise.all([
    timer.time("rateCard", () => resolveRateCard()),
    timer.time("apiCalls", () => apiCalls(from, to)),
    timer.time("billingChunks", () => Promise.all(chunks.map((chunk) => runChunk(chunk, onRecords)))),
  ]);
  const grailTruncated = outcomes.some((o) => o.truncated);
  const priced = priceRows(reattributeApiCallers(merger.values(), callers), typeRatesOf(rateCard));
  const resolutions = await timer.time("queryTextResolution", () =>
    Promise.all(priced.map((row) => resolveRowQueryText(sources, row.asset, row.queryText)))
  );

  const allRows: QueriesBilledRow[] = priced.map((row, index) => {
    const text = row.queryText === null ? null : previewText(row.queryText, QUERY_TEXT_PREVIEW_CHARS);
    const { status, candidates } = resolutions[index];
    const preview = candidates.length > 0 ? previewText(candidates[0].queryText, QUERY_TEXT_PREVIEW_CHARS) : null;
    return {
      queryKey: row.queryKey,
      queryText: text ? text.text : null,
      queryTextTruncated: text ? text.truncated : false,
      textKey: row.sampleQueryId,
      realQueryStatus: status,
      ...(preview ? { realQueryCandidateCount: candidates.length, realQueryPreview: preview.text, realQueryPreviewTruncated: preview.truncated } : {}),
      assetType: row.asset.assetType,
      assetId: row.asset.assetId,
      sourceContext: row.asset.sourceContext,
      ...(row.asset.objectId ? { objectId: row.asset.objectId } : {}),
      documentId: row.asset.documentId,
      appType: row.asset.appType,
      appContext: row.asset.appContext,
      deepLink: row.asset.deepLink,
      unattributed: row.asset.unattributed,
      table: row.table,
      dataType: row.dataType,
      user: row.user,
      executions: row.executions,
      billedGiB: row.billedGiB,
      billedCost: row.billedCost,
    };
  });

  const rows = fitWithRollup(allRows, RESPONSE_BYTE_BUDGET);
  const truncatedBy = grailTruncated ? "grail" : rows.length < allRows.length || rows.some((row) => row.rolledUp) ? "response" : null;
  return {
    from,
    to,
    rows,
    totals: totalsOf(allRows),
    truncated: truncatedBy !== null,
    truncatedBy,
    limit: { maxResultRecords: RESULT_LIMIT, maxResponseBytes: RESPONSE_BYTE_BUDGET },
    diagnostics: timer.snapshot(),
  };
}
