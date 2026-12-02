// One base query for the billed-execution checks (api/lib/billedExecutions.ts, billedPieces.ts).
//
// Five checks used to run a query of their own over the same billed executions: the ranked Missing Best
// Practices list, scan waste, the High-volume Query Owner (Zombie) check, the DQL-to-Metric Candidate check
// and the dashboard / notebook cost census. Each one repeated the scan and the billing join, which is what
// costs the time (measured live on older 7-day pieces: 5.5 to 7 s whichever check ran, and the one query
// below costs the same as any one of them). So the executions are grouped once, by
// (query text, user, resolved context, application context, app type, document), carrying the measures every
// check needs, and each check works out its own rows from those groups in code (derivations in the checks).
//
// Why table is not in the group key: a query that reads two tables would then be counted once per table, and
// a regrouped execution count would add one execution twice. The per-table measures are fields instead
// (TABLE_CLASSES), so a check that works per table (Zombie, DQL-to-Metric) reads them, and a check that does
// not (scan waste, the census) reads the totals.

import { type TimeRange, toNumber, toStr, toStrArray } from "./dql";
import { buildTruncateAtQuestionMarkDql } from "./clientSourceParse";
import { billedExecutionsDql } from "./billedExecutions";
import { mergeByKey, runBilledPieces, unionInto } from "./billedPieces";
import { createScopedMemo } from "./requestMemo";
import { typeRatesOf, type TypeRates } from "./typeRates";
import { resolveRateCard } from "../rateCard";

/** The tables a check treats separately. "nearzero" (metrics, events) is billed as included in Ingest & Process
 * (api/lib/billableTable.ts) and is left out of the "nz" measures; "other" is every remaining table. */
export const TABLE_CLASSES = ["logs", "spans", "bizevents", "security.events", "other"] as const;
export type TableClass = (typeof TABLE_CLASSES)[number];

export interface TableMeasure {
  /** Distinct billed query ids that read this class. */
  ids: number;
  /** On-demand GiB scanned in this class. */
  gib: number;
}

export interface ExecutionGroup {
  queryText: string;
  /** The raw user email (masked by whoever returns it). */
  userEmail: string;
  /** The service context, else the application context, else "workflow / query API / other". */
  resolvedAppContext: string;
  /** client.application_context ("" when none): "dynatrace.dashboards" / "dynatrace.notebooks" are documents. */
  applicationContext: string;
  appType: string;
  documentId: string;
  /** Distinct billed query ids, every table. */
  idsAll: number;
  /** sum(scanned_bytes), every table. */
  scannedBytesAll: number;
  /** On-demand GiB over every table, near-zero ones included (the denominator of a table's share of the cost). */
  gibAll: number;
  /** The billed cost of these executions (api/lib/billedExecutions.ts: each query priced per billing event at its
   * data type's Query rate), each query counted once. The sum over all groups is the Query card. */
  billedCostUsd: number;
  /** The measures over every table but the near-zero ones (metrics, events). */
  idsNz: number;
  gibNz: number;
  /** GiB of records that returned nothing / read a bucket that matched nothing. */
  zeroResultGiB: number;
  emptyBucketGiB: number;
  matchedBuckets: string[];
  /** The longest analysed timeframe, in days. */
  spanDays: number;
  tables: Record<TableClass, TableMeasure>;
  /** The table name of the "other" class (the first seen). */
  otherTable: string;
  sampleQueryId: string;
  queryPool: string;
  workflowContext: string;
  clientContext: string;
}

const GROUP_KEY_FIELDS = "query_string, user.email, resolvedAppContext, applicationContext, app_type, document_id";

function tableClassDql(): string {
  return `| fieldsAdd tc = if(table == "logs", "logs",
    else: if(table == "spans", "spans",
    else: if(table == "bizevents", "bizevents",
    else: if(table == "security.events", "security.events",
    else: if(table == "metrics" or table == "events", "nearzero", else: "other")))))`;
}


function tableMeasuresStage1Dql(): string {
  return TABLE_CLASSES.map((tc) => {
    const id = tc.replace(".", "_");
    return `n_${id} = countIf(tc == "${tc}"), g_${id} = sum(if(tc == "${tc}", gib, else: 0.0))`;
  }).join(",\n    ");
}

function tableMeasuresStage2Dql(): string {
  return TABLE_CLASSES.map((tc) => {
    const id = tc.replace(".", "_");
    return `ids_${id} = countIf(n_${id} > 0), gib_${id} = sum(g_${id})`;
  }).join(",\n    ");
}

/** One piece's query: the groups only; every threshold, ranking and limit is applied by the checks.
 * Two stages: one row per query id first (a query has several execution records, one per bucket, and its billed
 * cost is the query's, so it must be taken once), then one row per group. */
export function buildExecutionGroupsQuery(range: TimeRange, rates: TypeRates): string {
  return `${billedExecutionsDql(range, "", rates)}
| parse client.source, "LD '/ui/' LD:app_type '/' STRING:rawdocid"
${buildTruncateAtQuestionMarkDql("rawdocid", "document_id")}
| fieldsAdd resolvedAppContext = if(isNotNull(client.internal_service_context), client.internal_service_context,
    else: if(isNotNull(client.application_context), client.application_context,
    else: "workflow / query API / other"))
| fieldsAdd applicationContext = coalesce(client.application_context, "")
${tableClassDql()}
// toDouble: bytes / 1073741824 on a long is an integer division, so every record under 1 GiB would count as 0 (measured
// live: 35 GiB instead of 113,644 for one query with a million small records). Aggregate-then-divide did not need it.
| fieldsAdd gib = toDouble(scanned_bytes.on_demand) / 1073741824.0, nz = tc != "nearzero"
| summarize {query_string = takeFirst(query_string), user.email = takeFirst(user.email),
    resolvedAppContext = takeFirst(resolvedAppContext), applicationContext = takeFirst(applicationContext),
    app_type = takeFirst(app_type), document_id = takeFirst(document_id),
    scannedBytes = sum(scanned_bytes), gibAll = sum(gib), billedCostUsd = takeFirst(billed.billedCostUsd),
    nNz = countIf(nz), gibNz = sum(if(nz, gib, else: 0.0)),
    zero = sum(if(nz and delivered_records == 0, gib, else: 0.0)), empty = sum(if(nz and matched_records_ratio == 0, gib, else: 0.0)),
    buckets = collectDistinct(if(nz and matched_records_ratio > 0, bucket)),
    spanDays = max(if(nz, (toTimestamp(analysis_timeframe.end) - toTimestamp(analysis_timeframe.start)) / 1d)),
    ${tableMeasuresStage1Dql()},
    otherTable = takeFirst(if(tc == "other", table)), pool = takeFirst(query_pool),
    wf = takeFirst(client.workflow_context), cc = takeFirst(client.client_context)},
    by: {query_id}
| summarize {idsAll = count(), scannedBytesAll = sum(scannedBytes), gibAll = sum(gibAll), billedCostUsd = sum(billedCostUsd),
    idsNz = countIf(nNz > 0), gibNz = sum(gibNz), zeroResultGiB = sum(zero), emptyBucketGiB = sum(empty),
    matchedBuckets = collectDistinct(buckets, expand: true), spanDays = max(spanDays),
    ${tableMeasuresStage2Dql()},
    otherTable = takeFirst(otherTable), sampleQueryId = takeFirst(query_id), queryPool = takeFirst(pool),
    workflowContext = takeFirst(wf), clientContext = takeFirst(cc)},
    by: {${GROUP_KEY_FIELDS}}`;
}

const NUMERIC_FIELDS = ["idsAll", "scannedBytesAll", "gibAll", "billedCostUsd", "idsNz", "gibNz", "zeroResultGiB", "emptyBucketGiB"] as const;

function toGroup(record: Record<string, unknown>): ExecutionGroup {
  const tables = {} as Record<TableClass, TableMeasure>;
  for (const tc of TABLE_CLASSES) {
    const id = tc.replace(".", "_");
    tables[tc] = { ids: toNumber(record[`ids_${id}`]), gib: toNumber(record[`gib_${id}`]) };
  }
  return {
    queryText: toStr(record["query_string"]),
    userEmail: toStr(record["user.email"]),
    resolvedAppContext: toStr(record["resolvedAppContext"]),
    applicationContext: toStr(record["applicationContext"]),
    appType: toStr(record["app_type"]),
    documentId: toStr(record["document_id"]),
    idsAll: toNumber(record["idsAll"]),
    scannedBytesAll: toNumber(record["scannedBytesAll"]),
    gibAll: toNumber(record["gibAll"]),
    billedCostUsd: toNumber(record["billedCostUsd"]),
    idsNz: toNumber(record["idsNz"]),
    gibNz: toNumber(record["gibNz"]),
    zeroResultGiB: toNumber(record["zeroResultGiB"]),
    emptyBucketGiB: toNumber(record["emptyBucketGiB"]),
    matchedBuckets: toStrArray(record["matchedBuckets"]).filter(Boolean),
    spanDays: toNumber(record["spanDays"]),
    tables,
    otherTable: toStr(record["otherTable"]),
    sampleQueryId: toStr(record["sampleQueryId"]),
    queryPool: toStr(record["queryPool"]),
    workflowContext: toStr(record["workflowContext"]),
    clientContext: toStr(record["clientContext"]),
  };
}

/** Adds the groups of every piece up (counts and GiB sum, matched buckets union, the timeframe is the longest
 * seen) with the samples of the newest piece. An execution belongs to one piece and one group (the table is
 * not in the key), so the distinct counts add up exactly. */
export function mergeExecutionGroups(pieces: Record<string, unknown>[][]): ExecutionGroup[] {
  const merged = mergeByKey<ExecutionGroup, ExecutionGroup>(
    pieces
      .slice()
      .reverse()
      .flatMap((records) => records.map(toGroup)),
    (group) => JSON.stringify([group.queryText, group.userEmail, group.resolvedAppContext, group.applicationContext, group.appType, group.documentId]),
    (group) => ({
      ...group,
      idsAll: 0,
      scannedBytesAll: 0,
      gibAll: 0,
      billedCostUsd: 0,
      idsNz: 0,
      gibNz: 0,
      zeroResultGiB: 0,
      emptyBucketGiB: 0,
      matchedBuckets: [],
      spanDays: 0,
      tables: Object.fromEntries(TABLE_CLASSES.map((tc) => [tc, { ids: 0, gib: 0 }])) as Record<TableClass, TableMeasure>,
    }),
    (entry, group) => {
      for (const field of NUMERIC_FIELDS) entry[field] += group[field];
      entry.spanDays = Math.max(entry.spanDays, group.spanDays);
      unionInto(entry.matchedBuckets, group.matchedBuckets);
      for (const tc of TABLE_CLASSES) {
        entry.tables[tc].ids += group.tables[tc].ids;
        entry.tables[tc].gib += group.tables[tc].gib;
      }
      if (!entry.otherTable) entry.otherTable = group.otherTable;
    }
  );
  return Array.from(merged.values());
}

/** Result limit of one piece's groups; reaching it fails the load (a cut group list is never used). */
const MAX_GROUPS_PER_PIECE = 50_000;
// The groups of one window are shared by every check of one request (a few seconds is enough: they all start
// together) and by nothing else. Few entries: a window's groups are large.
const memo = createScopedMemo<ExecutionGroup[]>(30_000, 4);

/** The execution groups of a window (validated), loaded once and shared by the checks of one request. */
export function loadExecutionGroups(range: TimeRange): Promise<ExecutionGroup[]> {
  return memo.get(`${range.from}|${range.to}`, async () => {
    const rates = typeRatesOf(await resolveRateCard());
    const result = await runBilledPieces(range, (pieceRange) => buildExecutionGroupsQuery(pieceRange, rates), { maxResultRecords: MAX_GROUPS_PER_PIECE });
    if (result.truncated) throw new Error("The execution groups reached the result limit. Narrow the timeframe.");
    return mergeExecutionGroups(result.pieces);
  });
}

// The four checks of a query text, in code (the same tests the DQL made on lower(query_string)).

export interface QueryFlags {
  unbounded: boolean;
  noSampling: boolean;
  noBucket: boolean;
  selectAll: boolean;
  count: number;
}

/** The four Missing Best Practices checks. "No sampling ratio" applies to aggregations only. */
export function queryFlags(queryText: string): QueryFlags {
  const lower = queryText.toLowerCase();
  const unbounded = lower.includes("scanlimitgbytes:-1") || lower.includes("scanlimitgbytes: -1");
  const noSampling =
    !lower.includes("samplingratio") &&
    lower.includes("summarize") &&
    (lower.includes("count(") || lower.includes("sum(") || lower.includes("avg(") || lower.includes("countdistinct("));
  const noBucket = !lower.includes("bucket:") && !lower.includes("dt.system.bucket");
  const selectAll = !lower.includes("| fields ") && !lower.includes("| fieldskeep");
  return { unbounded, noSampling, noBucket, selectAll, count: [unbounded, noSampling, noBucket, selectAll].filter(Boolean).length };
}

/** A query that aggregates (the DQL-to-Metric Candidate test). */
export function looksAggregatable(queryText: string): boolean {
  const lower = queryText.toLowerCase();
  return lower.includes("summarize") && (lower.includes("count(") || lower.includes("sum(") || lower.includes("avg("));
}

/** The part of a group's billed cost that belongs to `gib` of its on-demand scan: the cost is the query's, and a
 * check that looks at some tables of it (logs only, say) takes that table's share of the scan. */
export function billedCostShare(group: ExecutionGroup, gib: number): number {
  if (!(group.billedCostUsd > 0) || !(group.gibAll > 0)) return 0;
  return group.billedCostUsd * Math.min(gib / group.gibAll, 1);
}
