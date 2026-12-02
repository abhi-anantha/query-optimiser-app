import { resolveTimeRange, toNumber, toStr, toStrArray, timeframeInputFailure, type TimeRange } from "./lib/dql";
import { mergeByKey, runBilledPieces, unionInto } from "./lib/billedPieces";
import { billedExecutionsDql, BILLED_EXECUTION_COUNT_DQL } from "./lib/billedExecutions";
import type { InvalidInputFailure } from "./lib/inputValidation";
import {
  fetchDashboardTiles,
  resolveAgainstFetchedTiles,
  type RealQueryCandidate,
  type RealQueryResolutionStatus,
} from "./lib/realQueryText";
import { buildTruncateAtQuestionMarkDql } from "./lib/clientSourceParse";
import { maskEmail } from "./lib/maskEmail";

// Verbatim port of Master Notebook section "Governance — High-refresh dashboard
// detection" — the 30-minute-window / >=25-execution threshold. Timeframe applied via
// runDql's defaultTimeframeStart/End, built live from the start.
//
// Phase 7a enrichment: added a document id/app type column via takeFirst (NOT
// collectDistinct) at both the per-window and outer summarize — deliberately avoids
// reintroducing the nested-array collectDistinct trap documented below for
// distinctUsers. This query is already scoped to client.application_context ==
// "dynatrace.dashboards", so a real document id is expected for these rows; confirmed
// live rather than assumed (see Phase 7a build-plan notes).
//
// Validated directly against the user (not blindly applied from an outside review):
// - `sort timestamp desc` added before the first summarize: takeFirst() without a
//   preceding sort is documented as non-deterministic — a genuine risk here since the
//   first summarize's group key (query_string, window) does NOT include document_id/
//   app_type, so a query saved on multiple dashboards could show an arbitrarily-picked
//   sample dashboard on different runs. Sorting by timestamp desc first pins the sample
//   to the most recent execution, deterministically. Low risk: `sort` is already used
//   safely elsewhere in this exact query (the final `sort totalExecutions desc`) and
//   throughout this app.
// - `collectDistinct(distinctUsers, expand: true)` was suggested to fix the nested-
//   array userCount at the DQL level instead of an app-layer post-fix. Initially
//   declined here as unverified — then actually tested live against a temporary
//   diagnostic App Function (not guessed): `expand: true` IS valid DQL and correctly
//   flattens the per-window arrays before deduplicating (confirmed: a real query group
//   whose raw nested collectDistinct produced userCount=14 — counting window-groups —
//   produced the real, correct userCount=10 distinct emails with expand: true, matching
//   this app's own separate flattenDistinctUsers() TS logic exactly). Applied below;
//   the TS-side flattenDistinctUsers() workaround is removed.
// - A sliding-window (vs. this fixed 30-minute grid) burst detector was also proposed,
//   to catch a real burst that straddles a fixed bucket boundary. NOT applied here:
//   real structural rewrite (dual offset grids or makeTimeseries/arrayMovingSum) with
//   cardinality/correctness risk this environment cannot live-test, and even the
//   offset-grid approach is a heuristic, not a complete fix — flagged back to the user
//   as a separate decision rather than implemented blind.
// - burstDensity (totalExecutions / windowsFlagged) is computed in TypeScript below,
//   not DQL — round() with a `decimals:` parameter is not used anywhere else in this
//   app and its syntax is unverified here; plain arithmetic on two already-fetched
//   numeric fields carries none of that risk.
// `single`: one piece, so the ranking and limit run in DQL as before; with several pieces the query stops
// at the per-query totals and mergeRefreshQueries() finishes in code (api/lib/billedPieces.ts). Piece
// boundaries fall on 30-minute marks, so no 30-minute window is split between two pieces.
const buildQuery = (range: TimeRange, single: boolean) => `${billedExecutionsDql(range, 'client.application_context == "dynatrace.dashboards"')}
| parse client.source, "LD '/ui/' LD:app_type '/' STRING:rawdocid"
${buildTruncateAtQuestionMarkDql("rawdocid", "document_id")}
| fieldsAdd window = bin(timestamp, 30m)
| sort timestamp desc
| summarize execCountInWindow = ${BILLED_EXECUTION_COUNT_DQL}, distinctUsers = collectDistinct(user.email),
    distinctSources = collectDistinct(client.source),
    sampleAppType = takeFirst(app_type), sampleDocumentId = takeFirst(document_id),
    by:{query_string, window}
| filter execCountInWindow >= 25
| summarize totalExecutions = sum(execCountInWindow), windowsFlagged = count(),
    distinctUsers = collectDistinct(distinctUsers, expand: true),
    sampleAppType = takeFirst(sampleAppType), sampleDocumentId = takeFirst(sampleDocumentId),
    by:{query_string}${
      single
        ? `
| fieldsAdd userCount = arraySize(distinctUsers)
| sort totalExecutions desc
| limit ${MAX_RAW_QUERIES}`
        : ""
    }`;

const MAX_RAW_QUERIES = 100;

/** Adds the per-query totals of every piece up (executions and flagged windows sum, users union,
 * the sample document from the newest piece) and keeps the MAX_RAW_QUERIES busiest queries. */
export function mergeRefreshQueries(pieces: Record<string, unknown>[][]): Record<string, unknown>[] {
  const merged = mergeByKey(
    pieces.slice().reverse().flat(),
    (record) => toStr(record?.["query_string"]),
    (record) => ({ ...record, totalExecutions: 0, windowsFlagged: 0, distinctUsers: [] as string[] }),
    (entry, record) => {
      entry.totalExecutions = toNumber(entry.totalExecutions) + toNumber(record?.["totalExecutions"]);
      entry.windowsFlagged = toNumber(entry.windowsFlagged) + toNumber(record?.["windowsFlagged"]);
      unionInto(entry.distinctUsers, toStrArray(record?.["distinctUsers"]));
    }
  );
  return Array.from(merged.values())
    .sort((a, b) => toNumber(b.totalExecutions) - toNumber(a.totalExecutions))
    .slice(0, MAX_RAW_QUERIES);
}

// Quadrant Build Plan (High-Refresh Dashboard regrouping phase) — raised from the
// original 30 to 100: this finding is now grouped by DASHBOARD after fetching (see
// below), so enough raw per-query rows must come back for that grouping to rank the
// real top-10 dashboards accurately, rather than ranking whatever 30 individual
// queries happened to have the highest execution counts on their own.

export interface HighRefreshDashboardQuery {
  queryText: string;
  /** Real, unmodified literal query candidate(s) recovered from the dashboard's own
   * document, each with its real tile number (see api/lib/realQueryText.ts). Empty when
   * nothing could be resolved (document inaccessible/deleted, or no matching tile) —
   * `queryText` is the honest masked fallback in that case. Length 1 is the normal,
   * unambiguous case; length 2+ is a genuine, confirmed-live collision (Phase 12/13) —
   * every candidate is real, but which one this specific execution came from cannot be
   * determined from the available data. */
  realQueryCandidates: RealQueryCandidate[];
  /** Phase 14: WHY realQueryCandidates is empty, when it is — "resolved" means it isn't
   * empty; "no_matching_tile" means the source document fetched fine as a real dashboard
   * but no tile's masked shape matched (e.g. edited/removed tile, or a tile built on
   * dashboard variables — see api/lib/realQueryText.ts); "inaccessible" means the
   * document itself could not be fetched (deleted or permission-denied); "not_applicable"
   * means this row carried no real document id at all (never actually observed on this
   * finding's own dashboard-scoped DQL filter, but handled defensively rather than
   * assumed impossible). Distinct, real, live-confirmed failure modes — not the same
   * "unavailable" state. */
  realQueryStatus: RealQueryResolutionStatus;
  totalExecutions: number;
  windowsFlagged: number;
  userCount: number;
  distinctUsers: string[];
  /** Average executions per flagged 30-min window for THIS query alone
   * (totalExecutions / windowsFlagged). */
  burstDensity: number;
}

// Regrouped by dashboard (real, validated finding: on a 14-day live window, 30 raw
// query rows spanned only 10 distinct dashboards, with one dashboard alone
// contributing 8 of them) — the actionable unit for "fix the auto-refresh interval"
// is the dashboard, not any one of its individual flagged tiles/queries. Each
// dashboard's own contributing queries are kept, in full, under `queries` — nothing
// is dropped, only re-presented one level up.
export interface HighRefreshDashboardRow {
  appType: string;
  documentId: string;
  /** Every real, distinct query on this dashboard that independently crossed the
   * >=25-executions-in-30-minutes threshold — length 1 is the common case, 2+ is a
   * genuinely busy dashboard with more than one over-refreshing tile. */
  queries: HighRefreshDashboardQuery[];
  /** Sum across every query in `queries` — a dashboard with 3 flagged queries at
   * 25 executions each is exactly as real a problem as 1 query at 75. */
  totalExecutions: number;
  /** Sum across every query in `queries` — distinct queries hitting their own
   * 30-minute window are genuinely independent incidents, even when their windows
   * overlap in wall-clock time. */
  windowsFlagged: number;
  /** Distinct, UNIONED across every query in `queries` (a user who triggered two of
   * this dashboard's flagged queries is counted once, not twice). */
  userCount: number;
  distinctUsers: string[];
  /** Recomputed from the dashboard-level sums above (totalExecutions / windowsFlagged)
   * — deliberately NOT an average of each query's own burstDensity. Per-tile detail is
   * unavailable for most dashboards (many resolve only to "no_matching_tile" or
   * "inaccessible" — see realQueryStatus on each query), so the per-QUERY "30-min
   * Windows >=25 Execs" measure rolled up to the dashboard is the meaningful real
   * figure here, not a tile-level one this data mostly can't provide anyway. */
  burstDensity: number;
}

// Real bug found in the Master Notebook's own query (query text NOT altered originally,
// per that phase's "port verbatim" instruction): the outer `collectDistinct(distinctUsers)`
// used to collect the ALREADY-ARRAY per-window `distinctUsers` values as-is without
// flattening — real DQL output was an array of arrays (one per flagged window), and
// `userCount = arraySize(distinctUsers)` counted WINDOW-GROUPS, not distinct users
// (confirmed live: one real row showed userCount=81 with the raw field an array of 81
// small per-window arrays, most sharing the same handful of real user emails). Now
// fixed directly in the query via `collectDistinct(distinctUsers, expand: true)` (see
// the QUERY comment above — tested live, confirmed correct) instead of this TS-side
// workaround, which is no longer needed.
//
// Real, confirmed platform discovery (reported directly by the user, with a real
// dashboard's exported JSON as evidence): `query_string` itself — what this function
// used to return verbatim as "Full DQL" — is NOT the literal, human-authored DQL. Grail
// masks every double-quoted string literal to "*" before recording it in
// dt.system.query_executions (confirmed live: `query_string` for a real execution
// matched the user's real dashboard tile query byte-for-byte ONLY after masking every
// string literal in the tile's own query the same way). `realQueryText` below recovers
// the genuine literal query from the dashboard document itself — see
// api/lib/realQueryText.ts for the full mechanism and why it's scoped to dashboards.
const TOP_DASHBOARD_COUNT = 10;

interface RawQueryRow {
  queryText: string;
  appType: string;
  documentId: string;
  totalExecutions: number;
  windowsFlagged: number;
  userCount: number;
  distinctUsers: string[];
  burstDensity: number;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export default async function (
  payload: unknown = undefined
): Promise<HighRefreshDashboardRow[] | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const range = resolveTimeRange(payload);
  const result = await runBilledPieces(range, (pieceRange, single) => buildQuery(pieceRange, single), { maxResultRecords: 50_000 });
  if (result.truncated) throw new Error("The High-Refresh Dashboard check reached its result limit. Narrow the timeframe.");
  const rawRows: RawQueryRow[] = mergeRefreshQueries(result.pieces).map((record) => {
    const distinctUsers = toStrArray(record?.["distinctUsers"]);
    const totalExecutions = toNumber(record?.["totalExecutions"]);
    const windowsFlagged = toNumber(record?.["windowsFlagged"]);
    return {
      queryText: toStr(record?.["query_string"]),
      appType: toStr(record?.["sampleAppType"]),
      documentId: toStr(record?.["sampleDocumentId"]),
      totalExecutions,
      windowsFlagged,
      userCount: distinctUsers.length,
      // Security Fix Prompt S2, Part B (Security_Findings.md, S-06): masked at the API
      // boundary — count above is taken from the real, pre-mask list so masking
      // (which could theoretically collapse two distinct real emails onto the same
      // masked string) never skews it.
      distinctUsers: distinctUsers.map(maskEmail),
      burstDensity: windowsFlagged > 0 ? round1(totalExecutions / windowsFlagged) : 0,
    };
  });

  // Group by documentId — never merge rows with no real document id together under
  // one false group; each gets its own singleton key instead (defensive: this finding's
  // own DQL filter is already dashboard-scoped, and every row observed live carries a
  // real document id, but nothing here assumes that can never fail).
  const groups = new Map<string, { appType: string; documentId: string; queries: RawQueryRow[] }>();
  rawRows.forEach((row, index) => {
    const key = row.documentId || `__no_document_id__${index}`;
    const group = groups.get(key);
    if (group) {
      group.queries.push(row);
    } else {
      groups.set(key, { appType: row.appType, documentId: row.documentId, queries: [row] });
    }
  });

  // Rank dashboards by their own summed totalExecutions (the same real signal the
  // original per-query `sort totalExecutions desc` used, scaled up one level) and keep
  // only the top 10 — "reduce the pulling": tile resolution below fetches each real
  // dashboard document ONCE, so capping here directly caps how many real document
  // fetches this function ever performs, regardless of how many raw query rows (up to
  // 100) came back from Grail.
  const rankedGroups = [...groups.values()]
    .sort((a, b) => b.queries.reduce((s, q) => s + q.totalExecutions, 0) - a.queries.reduce((s, q) => s + q.totalExecutions, 0))
    .slice(0, TOP_DASHBOARD_COUNT);

  return Promise.all(
    rankedGroups.map(async (group) => {
      // Fetched exactly once per retained dashboard, regardless of how many of its own
      // queries are in `group.queries` — the real fix for the duplicate-fetch problem
      // (previously: one document fetch per flagged QUERY, not per dashboard).
      const fetched = group.documentId ? await fetchDashboardTiles(group.documentId) : null;

      const queries: HighRefreshDashboardQuery[] = group.queries.map((row) => {
        const resolution = fetched
          ? resolveAgainstFetchedTiles(fetched, row.queryText)
          : { status: "not_applicable" as RealQueryResolutionStatus, candidates: [] as RealQueryCandidate[] };
        return {
          queryText: row.queryText,
          realQueryCandidates: resolution.candidates,
          realQueryStatus: resolution.status,
          totalExecutions: row.totalExecutions,
          windowsFlagged: row.windowsFlagged,
          userCount: row.userCount,
          distinctUsers: row.distinctUsers,
          burstDensity: row.burstDensity,
        };
      });

      const totalExecutions = queries.reduce((sum, q) => sum + q.totalExecutions, 0);
      const windowsFlagged = queries.reduce((sum, q) => sum + q.windowsFlagged, 0);
      // Union, not sum — a user who triggered more than one of this dashboard's own
      // flagged queries is one real person, counted once at the dashboard level (the
      // masked strings are deduped directly; masking is deterministic, so two
      // occurrences of the SAME real email always produce the same masked string).
      const distinctUsers = Array.from(new Set(queries.flatMap((q) => q.distinctUsers)));

      return {
        appType: group.appType,
        documentId: group.documentId,
        queries,
        totalExecutions,
        windowsFlagged,
        userCount: distinctUsers.length,
        distinctUsers,
        burstDensity: windowsFlagged > 0 ? round1(totalExecutions / windowsFlagged) : 0,
      };
    })
  );
}
