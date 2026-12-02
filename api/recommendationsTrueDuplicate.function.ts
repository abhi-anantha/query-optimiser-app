import { resolveTimeRange, toNumber, toStr, toStrArray, timeframeInputFailure, type TimeRange } from "./lib/dql";
import { mergeByKey, runBilledPieces, unionInto } from "./lib/billedPieces";
import { billedExecutionsDql, BILLED_EXECUTION_COUNT_DQL } from "./lib/billedExecutions";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { resolveRateCard } from "./rateCard";
import { queryRateForTable, typeRatesOf, type TypeRates } from "./lib/typeRates";
import { resolveRealQueryText, type RealQueryCandidate, type RealQueryResolutionStatus } from "./lib/realQueryText";
import { maskEmail } from "./lib/maskEmail";
import { costExemptReasonForTable } from "./lib/billableTable";
import { buildTruncateAtQuestionMarkDql } from "./lib/clientSourceParse";

// Verbatim port of Master Notebook section "Governance — Duplicate query patterns,
// real document_id resolution" — the docIdCount vs userCount distinction, confirmed
// the single most important governance rule in this build. Timeframe applied via
// runDql's defaultTimeframeStart/End (established Bug #2/#6 pattern), not an inline
// `now() - 30d` filter — built live from the start per Phase 6's own reminder.
//
// Phase 7a enrichment: added `table` to the group key and a cost column. `document_id`
// is parsed from a scalar field (client.source), so collectDistinct(document_id) here
// produces a genuinely flat array — this does NOT hit the nested-array
// collectDistinct trap fixed for High-Refresh Dashboard (that bug was specifically
// about collectDistinct applied to an ALREADY-array field); confirmed via the existing
// live `distinctDocIds` output before this change, which was already flat.
// Phase 8c: the Query rate is interpolated from the live, editable rate card.
//
// Real, confirmed data-integrity bug fixed here (reported directly by the user): the
// Recommendations tab's detail panel labeled `normalizedQuery` (lowercased, every run
// of digits replaced with a literal "?", newlines flattened to spaces — a lossy dedup
// GROUP KEY, not any one real query's text) as "Full DQL". That string is a synthesized
// template and, by construction, can legitimately not match any single real executed
// query character-for-character — exactly what the user suspected. `normalizedQuery`
// itself is not removed (ui/app/lib/queryMatch.ts still needs it, unchanged, to match a
// Query Inventory row into the correct duplicate group), but a genuine, unmodified
// sample of one real execution's query text is now also captured via takeFirst() —
// the same real-sampling convention already used for sampleQueryId directly above it —
// so the UI can show real DQL as real DQL, and the normalized pattern separately and
// honestly labeled as what it is.
// Requested directly by the user (validated, not blindly applied from an outside
// review): the normalization pipeline previously only collapsed "\n" — real queries
// authored on Windows (CRLF), with tabs, or with irregular spacing could differ from an
// otherwise-identical query ONLY in whitespace and silently fail to join into the same
// duplicate group (a false NEGATIVE — under-reporting, never a wrong match, since a
// stricter match can only miss real duplicates, not invent fake ones).
//
// Real bug caught before shipping (empirically tested against a live temporary
// diagnostic App Function, not guessed): a first version of this used a bare
// `replacePattern(x, " +", " ")` and `replacePattern(x, "^ +| +$", "")` to collapse/
// trim whitespace, reasoning that avoiding an unverified `trim()` call was the safer
// choice — but DQL's pattern grammar rejects a literal character followed directly by
// a quantifier ("extraneous input '+' expecting <EOF>"); the quantified atom must be
// inside a character class. `trim()` itself, tested the same way, IS valid DQL and
// works exactly as expected (confirmed live). Fixed by using `replacePattern(x, "[ ]+",
// " ")` (bracket-wrapped, mirroring why "[0-9]+" already worked above) to collapse runs
// of spaces, then the real `trim()` function for the edges — simpler and now confirmed-
// working, unlike the original regex-alternation attempt. ui/app/lib/queryMatch.ts's
// normalizeQueryText mirrors this exact sequence — the join key only works if both
// sides stay identical.
//
// `sort timestamp desc` added before the summarize for the same reason as
// the High-Refresh Dashboard function's identical fix: takeFirst()
// (sampleQueryId, sampleQueryText) is documented as non-deterministic without a
// preceding sort, and this query's group key (normalizedQuery, app_type, table) can
// span multiple distinct real executions — sorting pins the sample to the most recent
// one, deterministically.
// Q20-D — the shared detection pipeline (everything up to the ranking/limit tail), used
// verbatim by both queries below so they can never drift apart.
// R3: the estimate uses the Query rate of the row's table's data type (api/lib/typeRates.ts);
// the metrics/events $0 rule and everything else in this finding are unchanged.
// One query per piece of the window (api/lib/billedPieces.ts): the groups only. userCount, the finding
// type, cost, query A (top 100 by execCount) and query B (TRUE_DUPLICATE only, top 100) are worked out in
// code from the merged groups (duplicateRecords), because user and document sets must be unioned across
// pieces before they can be counted. `single`: one piece, so the userCount > 1 filter can run in DQL.
function buildGroupQuery(range: TimeRange, single: boolean): string {
  return `${billedExecutionsDql(range, 'client.application_context == "dynatrace.dashboards" or client.application_context == "dynatrace.notebooks"')}
| fieldsAdd normalizedQuery = lower(query_string)
| fieldsAdd normalizedQuery = replacePattern(normalizedQuery, "[0-9]+", "?")
| fieldsAdd normalizedQuery = replaceString(normalizedQuery, "\r\n", " ")
| fieldsAdd normalizedQuery = replaceString(normalizedQuery, "\r", " ")
| fieldsAdd normalizedQuery = replaceString(normalizedQuery, "\n", " ")
| fieldsAdd normalizedQuery = replaceString(normalizedQuery, "\t", " ")
| fieldsAdd normalizedQuery = replacePattern(normalizedQuery, "[ ]+", " ")
| fieldsAdd normalizedQuery = trim(normalizedQuery)
| parse client.source, "LD '/ui/' LD:app_type '/' STRING:rawdocid"
${buildTruncateAtQuestionMarkDql("rawdocid", "document_id")}
| sort timestamp desc
| summarize execCount = ${BILLED_EXECUTION_COUNT_DQL}, distinctUsers = collectDistinct(user.email),
    distinctDocIds = collectDistinct(document_id), sampleQueryId = takeFirst(query_id),
    sampleQueryText = takeFirst(query_string),
    totalScannedOnDemand = sum(scanned_bytes.on_demand),
    by:{normalizedQuery, app_type, table}${
      single
        ? `
| fieldsAdd userCount = arraySize(distinctUsers)
| filter userCount > 1`
        : ""
    }`;
}

const TOP_N = 100;

/** The merged, derived groups, as the two queries produced them before: `a` is every group with more
 * than one user, top 100 by execCount (TRUE_DUPLICATE and SHARED_ASSET_OK alike, user decision D6);
 * `b` is the TRUE_DUPLICATE groups only, top 100 (Q20-D: in `a`, high-volume SHARED_ASSET_OK groups
 * crowd real duplicates out of the 100). Groups are merged newest piece first so the sample is the most
 * recent execution (the `sort timestamp desc` before takeFirst). Metrics and events DQL is billed as
 * included in Ingest & Process, so those tables cost 0 here (api/lib/billableTable.ts). */
export function duplicateRecords(
  pieces: Record<string, unknown>[][],
  rates: TypeRates
): { a: Record<string, unknown>[]; b: Record<string, unknown>[] } {
  const merged = mergeByKey(
    pieces.slice().reverse().flat(),
    (record) => JSON.stringify([toStr(record?.["normalizedQuery"]), toStr(record?.["app_type"]), toStr(record?.["table"])]),
    (record) => ({ ...record, execCount: 0, totalScannedOnDemand: 0, distinctUsers: [] as string[], distinctDocIds: [] as string[] }),
    (entry, record) => {
      entry.execCount = toNumber(entry.execCount) + toNumber(record?.["execCount"]);
      entry.totalScannedOnDemand = toNumber(entry.totalScannedOnDemand) + toNumber(record?.["totalScannedOnDemand"]);
      unionInto(entry.distinctUsers, toStrArray(record?.["distinctUsers"]));
      unionInto(entry.distinctDocIds, toStrArray(record?.["distinctDocIds"]));
    }
  );
  const groups = Array.from(merged.values())
    .map((entry) => {
      const table = toStr(entry["table"]);
      const userCount = (entry.distinctUsers).length;
      const docIdCount = (entry.distinctDocIds).length;
      const totalScannedOnDemandGiB = toNumber(entry.totalScannedOnDemand) / 1073741824;
      return {
        ...entry,
        userCount,
        docIdCount,
        findingType: docIdCount > 1 ? "TRUE_DUPLICATE" : "SHARED_ASSET_OK",
        totalScannedOnDemandGiB,
        estimatedCostUsd: table === "metrics" || table === "events" ? 0 : totalScannedOnDemandGiB * queryRateForTable(rates, table),
      };
    })
    .filter((entry) => toNumber(entry.userCount) > 1)
    .sort((x, y) => toNumber(y.execCount) - toNumber(x.execCount));
  return {
    a: groups.slice(0, TOP_N),
    b: groups.filter((entry) => entry.findingType === "TRUE_DUPLICATE").slice(0, TOP_N),
  };
}

type DuplicateGroupKey = Pick<TrueDuplicateRow, "normalizedQuery" | "appType" | "table" | "execCount">;

/** The summarize group key — `by:{normalizedQuery, app_type, table}` — identifies a row. */
function duplicateGroupKey(row: DuplicateGroupKey): string {
  return `${row.normalizedQuery}\u0000${row.appType}\u0000${row.table}`;
}

/** Q20-D — every row of query A, unchanged, plus every row of query B (TRUE_DUPLICATE
 * only) whose group is not already in A; ordered execCount desc. The sort is stable and
 * A is already execCount-desc, so A's own relative order is kept exactly. */
export function mergeDuplicateRows<T extends DuplicateGroupKey>(rowsA: T[], rowsB: T[]): T[] {
  const seen = new Set(rowsA.map(duplicateGroupKey));
  const merged = [...rowsA];
  for (const row of rowsB) {
    const key = duplicateGroupKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(row);
  }
  return merged.sort((a, b) => b.execCount - a.execCount);
}

export type DuplicateFindingType = "TRUE_DUPLICATE" | "SHARED_ASSET_OK";

export interface TrueDuplicateRow {
  normalizedQuery: string;
  appType: string;
  /** Requested directly by the user: a real App Context column. This query's scope
   * filter already restricts every row to dashboards or notebooks (`app_type` is part
   * of the group key, so a group can never mix the two), so this is derived from the
   * already-real `appType` value using the same real "dynatrace.dashboards"/
   * "dynatrace.notebooks" mapping every other document-type check in this app already
   * uses (see deepLink.ts/assetWorkspaceSummary.function.ts) — not a new DQL field. */
  applicationContext: string;
  table: string;
  execCount: number;
  userCount: number;
  docIdCount: number;
  distinctUsers: string[];
  distinctDocIds: string[];
  sampleQueryId: string;
  /** A real, unmodified example execution's actual query text (one sample from the
   * group, via takeFirst — not a synthesized/normalized value). NOTE: like every
   * query_string value from dt.system.query_executions, this is itself platform-masked
   * (every string literal replaced with "*" by Grail before it's ever recorded — see
   * api/lib/realQueryText.ts) — it is real and unmodified BY THIS APP, but not
   * necessarily the literal, human-authored query. realQueryText below recovers that
   * when possible. */
  sampleQueryText: string;
  /** Genuine, literal query candidate(s) recovered from one of distinctDocIds' own
   * documents (dashboard tiles only — see api/lib/realQueryText.ts), each with its real
   * tile number. Empty when nothing could be resolved (no accessible dashboard document
   * had a matching tile, or every document is a notebook) — sampleQueryText is the
   * honest masked fallback in that case. Length 2+ is a genuine, confirmed-live
   * collision (Phase 12/13) — see api/lib/realQueryText.ts's own comment. */
  realQueryCandidates: RealQueryCandidate[];
  /** Phase 14: WHY realQueryCandidates is empty, when it is — see the identical field
   * on HighRefreshDashboardRow / api/lib/realQueryText.ts for the real, live-confirmed
   * distinction between "no_matching_tile" and "inaccessible". */
  realQueryStatus: RealQueryResolutionStatus;
  findingType: DuplicateFindingType;
  totalScannedOnDemandGiB: number;
  estimatedCostUsd: number;
  /** Phase 26d: see the identical field on ZombieQueryRow — non-empty only when
   * estimatedCostUsd is $0 due to an empirically near-zero-billed table
   * (api/lib/billableTable.ts), not a genuine zero-scan row. */
  costExemptReason: string;
}

// Real, confirmed platform discovery (reported directly by the user, with a real
// dashboard's exported JSON as evidence): query_string — and therefore sampleQueryText
// above, which is taken directly from it — is NOT the literal, human-authored DQL.
// Grail masks every double-quoted string literal to "*" before recording it in
// dt.system.query_executions (confirmed live: query_string for a real execution matched
// the user's real dashboard tile query byte-for-byte ONLY after masking every string
// literal in the tile's own query the same way). realQueryText recovers the genuine
// literal query from one of this finding's own documents — see api/lib/realQueryText.ts
// for the full mechanism and why it's scoped to dashboard documents.
export default async function (
  payload: unknown = undefined
): Promise<TrueDuplicateRow[] | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const rateCard = await resolveRateCard();
  const rates = typeRatesOf(rateCard);
  const timeRange = resolveTimeRange(payload);
  const result = await runBilledPieces(timeRange, (pieceRange, single) => buildGroupQuery(pieceRange, single), { maxResultRecords: 50_000 });
  // Never rank a cut list of groups.
  if (result.truncated) throw new Error("The Duplicate Query check reached its result limit. Narrow the timeframe.");
  const { a: recordsA, b: recordsB } = duplicateRecords(result.pieces, rates);
  const toRow = (record: Record<string, unknown>): Omit<TrueDuplicateRow, "realQueryCandidates" | "realQueryStatus"> => {
    const table = toStr(record?.["table"]);
    return {
    normalizedQuery: toStr(record?.["normalizedQuery"]),
    appType: toStr(record?.["app_type"]),
    applicationContext: toStr(record?.["app_type"]) === "notebook" ? "dynatrace.notebooks" : "dynatrace.dashboards",
    table,
    execCount: toNumber(record?.["execCount"]),
    userCount: toNumber(record?.["userCount"]),
    docIdCount: toNumber(record?.["docIdCount"]),
    // Security Fix Prompt S2, Part B (Security_Findings.md, S-06): masked at the API
    // boundary — userCount above is taken from the real, pre-mask DQL-computed value,
    // unaffected.
    distinctUsers: toStrArray(record?.["distinctUsers"]).map(maskEmail),
    distinctDocIds: toStrArray(record?.["distinctDocIds"]),
    sampleQueryId: toStr(record?.["sampleQueryId"]),
    sampleQueryText: toStr(record?.["sampleQueryText"]),
    findingType: toStr(record?.["findingType"]) === "TRUE_DUPLICATE" ? "TRUE_DUPLICATE" : "SHARED_ASSET_OK",
    totalScannedOnDemandGiB: toNumber(record?.["totalScannedOnDemandGiB"]),
    estimatedCostUsd: toNumber(record?.["estimatedCostUsd"]),
    costExemptReason: costExemptReasonForTable(table),
  };
  };
  const rows = mergeDuplicateRows(recordsA.map(toRow), recordsB.map(toRow));

  const resolutions = await Promise.all(
    rows.map((row) => resolveRealQueryText(row.distinctDocIds, row.sampleQueryText))
  );

  return rows.map((row, index) => ({
    ...row,
    realQueryCandidates: resolutions[index].candidates,
    realQueryStatus: resolutions[index].status,
  }));
}
