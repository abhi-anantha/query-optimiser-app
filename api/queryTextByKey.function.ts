import { getEnvironmentUrl } from "@dynatrace-sdk/app-environment";
import { isResultTruncated, resolveTimeRange, runDqlWithRetry, timeframeInputFailure } from "./lib/dql";
import { parseInput, type InvalidInputFailure } from "./lib/inputValidation";
import { QuerySourceLoader, type QueryTextCandidate, type QueryTextStatus } from "./lib/querySources";
import {
  apiCallAsset,
  ApiCallIndex,
  assetOfRecord,
  buildApiCallQuery,
  buildTextByIdsQuery,
  EXECUTION_LOOKBACK_MS,
  isoOf,
  resolveRowQueryText,
  textKeysOf,
  timestampMs,
  type QueryAssetType,
} from "./lib/queriesBilled";

// R7b-1b — the full query text and real-query candidates behind Queries rows, loaded when
// the detail panel opens (api/queriesBilled returns a 200-character preview, so its 30-day
// list fits the response budget). Input: the window of the list and up to MAX_TEXT_KEYS row
// `textKey`s (each one of the row's own executions, a query_id). One DQL reads those query
// ids' billing events and executions (the list's classification, buildTextByIdsQuery); the
// stored queries are then fetched and matched exactly as for the list
// (api/lib/querySources.ts). A key that is not a query_id is rejected before any query; a key
// with no billing event in the window comes back `found: false`.

export interface QueryTextByKeyItem {
  textKey: string;
  /** False when the window has no billing event for this execution. */
  found: boolean;
  /** The full executed text (Grail masks string literals and comments); null when the
   * execution was not found. */
  queryText: string | null;
  table: string | null;
  assetType: QueryAssetType | null;
  assetId: string | null;
  objectId?: string;
  realQueryStatus: QueryTextStatus;
  /** Every matching stored query, full text. */
  realQueryCandidates: QueryTextCandidate[];
}

export interface QueryTextByKeyResult {
  from: string;
  to: string;
  items: QueryTextByKeyItem[];
}

function environmentUrlOrEmpty(): string {
  try {
    return getEnvironmentUrl();
  } catch {
    return "";
  }
}

function nullableStr(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export default async function (payload: unknown = undefined): Promise<QueryTextByKeyResult | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const { from, to } = resolveTimeRange(payload);
  // More than MAX_TEXT_KEYS keys, or a key that is not a query_id: INVALID_INPUT, no query.
  const parsedKeys = parseInput(() => textKeysOf(payload));
  if (parsedKeys.ok === false) return parsedKeys.failure;
  const keys = parsedKeys.value;
  if (keys.length === 0) return { from, to, items: [] };

  const query = buildTextByIdsQuery(keys, isoOf(Date.parse(from) - EXECUTION_LOOKBACK_MS), to);
  const result = await runDqlWithRetry(query, { from, to }, { maxResultRecords: 1000 });
  const byId = new Map<string, Record<string, unknown>>();
  for (const record of result.records) {
    const id = nullableStr(record?.["query_id"]);
    if (id && record && !byId.has(id)) byId.set(id, record);
  }

  const environmentUrl = environmentUrlOrEmpty();
  // The list's API call matching, only for a key that needs it: the audited calls around
  // those executions (one small query).
  const assets = new Map(Array.from(byId, ([id, record]) => [id, assetOfRecord(record, environmentUrl)]));
  const apiItems = Array.from(byId).filter(([id]) => assets.get(id)?.assetType === "Query API / Integration");
  let calls: ApiCallIndex | null = null;
  const starts = apiItems.map(([, r]) => timestampMs(r["apiStart"])).filter((t): t is number => t !== null);
  const ends = apiItems.map(([, r]) => timestampMs(r["apiEnd"])).filter((t): t is number => t !== null);
  if (starts.length > 0 && ends.length > 0) {
    try {
      const query = buildApiCallQuery(isoOf(Math.min(...starts) - 60_000), isoOf(Math.max(...ends) + 60_000));
      const audit = await runDqlWithRetry(query, { from, to }, { maxResultRecords: 100_000 });
      if (!isResultTruncated(audit)) calls = new ApiCallIndex(audit.records.filter((r): r is NonNullable<typeof r> => r !== null));
    } catch {
      // Unattributed, as the list shows it when its own audit query fails.
    }
  }
  const sources = new QuerySourceLoader();
  const items = await Promise.all(
    keys.map(async (textKey): Promise<QueryTextByKeyItem> => {
      const record = byId.get(textKey);
      if (!record) {
        return { textKey, found: false, queryText: null, table: null, assetType: null, assetId: null, realQueryStatus: "not_applicable", realQueryCandidates: [] };
      }
      const base = assets.get(textKey) ?? assetOfRecord(record, environmentUrl);
      const asset = calls
        ? apiCallAsset(base, calls.match(nullableStr(record["user.id"]) ?? "", timestampMs(record["apiStart"]), timestampMs(record["apiEnd"])))
        : base;
      const queryText = nullableStr(record["queryText"]);
      const resolution = await resolveRowQueryText(sources, asset, queryText);
      return {
        textKey,
        found: true,
        queryText,
        table: nullableStr(record["dataTable"]),
        assetType: asset.assetType,
        assetId: asset.assetId,
        ...(asset.objectId ? { objectId: asset.objectId } : {}),
        realQueryStatus: resolution.status,
        realQueryCandidates: resolution.candidates,
      };
    })
  );
  return { from, to, items };
}
