import { resolveTimeRange, runDqlWithRetry, toNumber, toStr, timeframeInputFailure } from "./lib/dql";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { resolveRateCard } from "./rateCard";
import { billedQueryCostDql, typeRatesOf, type TypeRates } from "./lib/typeRates";
import { ATTRIBUTION_FIELD_DQL, BILLED_QUERY_EVENTS_DQL } from "./lib/contextCostCensus";

// Real bug fix (found live): the original version of this function tried to "stitch"
// billing events (dt.system.events) to execution metadata (dt.system.query_executions)
// by grouping EACH side `by:{query_id}` separately, then joining the two result sets in
// JS. That looked reasonable but was fundamentally broken at this tenant's real scale —
// confirmed live via a temporary debug function: query_id is essentially per-EXECUTION
// (11.95M distinct values across 24.3M execution rows in a 30-day window; the busiest
// repeated query_id was still only reused 17 times), not a small, stable per-query-
// definition ID. A `summarize ... by:{query_id}` on either side therefore tries to
// materialize millions of groups, which is exactly what silently truncated (before this
// function had a truncation check at all) and caused the exact bug reported directly by
// the user: a wider 30-day window returning FEWER matching rows for one app than a
// narrower 7-day window — impossible unless the aggregate was being silently cut off
// inconsistently between the two calls. Once a real truncation check (assertNotTruncated)
// was added, it correctly started throwing instead of returning wrong numbers — but the
// table then went permanently empty, since even a 10,000-row cap is nowhere near 11.95M.
//
// Also confirmed live: a `lookup [...]` redesign (join billing events to per-query_id
// execution metadata via Grail's native lookup command, matching inventoryEnriched.
// function.ts's own established pattern) does NOT work here either — it fails with a
// real "lookup table too large" error from Grail, because the lookup subquery's own
// right-side table (also grouped by query_id) is too large for a lookup at this scale.
//
// The actual fix needs no join or per-query_id grouping at all: dumping a raw sample of
// dt.system.events billing rows (via the same debug function) showed they ALREADY carry
// client.internal_service_context (96.8% of rows), client.application_context (2.5%),
// client.source (98.8%), and user.email (100%) directly on the row — dt.system.events is
// a superset event stream that dt.system.query_executions is itself derived from, not a
// separate table needing a join to recover this context. (query_pool is the one
// exception — confirmed 0/2,159,061 billing rows have it; it's populated only on
// dt.system.query_executions, so it's correctly left out of the classification below,
// unlike the sibling attributionServiceAppBreakdown.function.ts which can use it.)
// This mirrors that sibling function's own already-proven, single-pass, no-join
// classify-then-summarize-by-small-category pattern exactly, applied to the billing
// event stream instead of the execution stream — real "actual billed cost," not an
// estimate derived from scanned bytes.
//
// "queryCount" (the user's own real ask — a per-app distinct-query count, not just an
// event count) uses countDistinctApprox(query_id), a real Grail DQL function confirmed
// live (HyperLogLog-based: matched the exact tenant-wide value within ~0.2% of a true
// `summarize by:{query_id}` count) — safe at any scale, unlike collectDistinct(), which
// materializes a real array and would hit the exact same result-size problem this whole
// bug was about.
//
// Real fix for the "Other" bucket, requested directly by the user ("there shouldn't be
// any Others or missing context"): a bounded (50-row), scale-safe lookup test against
// dt.system.query_executions for real billing events with no internal_service_context
// AND no application_context showed every one of them has query_pool == "API" on the
// execution side — and a direct, single-table, no-join aggregate over ALL 85,806 such
// executions tenant-wide confirmed this holds 100% of the time, zero exceptions. This
// is the same real finding already established for the Cost by Source table (Phase 9g)
// — a query with no known service/app context reached Grail through a direct API call,
// not through Dashboards/Notebooks/a recognized automation. query_pool itself isn't
// present on billing events (confirmed 0/2,159,061 rows), so this is applied as a
// direct classification rule here rather than a per-row read — a full-scale join to
// recover the literal query_pool value was tested and confirmed infeasible (real
// "lookup table too large" error from Grail even with an unbounded, unaggregated right
// side), so this is not "unmatched query_ids that need inventoryEnriched.function.ts
// fixed" — the join itself isn't viable at this row count, and isn't needed given the
// classification is already provably exhaustive.
// Q20-B: the billing population and the attribution expression are shared with
// api/lib/contextCostCensus.ts (the Quadrant's per-context cost), so every row here is
// covered there by construction — same events, same classification.
// R3: billed cost priced per billing event at its own data type's Query rate (event.type).
function buildQuery(rates: TypeRates): string {
  return `${BILLED_QUERY_EVENTS_DQL}
| ${ATTRIBUTION_FIELD_DQL}
| summarize billedEventCount = count(), totalBilledBytes = sum(toDouble(billed_bytes)),
    estimatedBilledCostUsd = sum(${billedQueryCostDql(rates)}),
    queryCount = countDistinctApprox(query_id),
    sampleContext = takeFirst(if(isNotNull(client.internal_service_context), client.internal_service_context, else: client.application_context)),
    by:{attribution}
| sort totalBilledBytes desc`;
}

export interface BilledServiceAppBreakdownRow {
  attribution: string;
  billedEventCount: number;
  queryCount: number;
  totalBilledGiB: number;
  estimatedBilledCostUsd: number;
  sampleContext: string | null;
}

export default async function (
  payload: unknown = undefined
): Promise<BilledServiceAppBreakdownRow[] | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const rateCard = await resolveRateCard();
  const result = await runDqlWithRetry(buildQuery(typeRatesOf(rateCard)), resolveTimeRange(payload));

  return result.records.map((record) => {
    const sampleContext = record?.["sampleContext"];
    const totalBilledGiB = toNumber(record?.["totalBilledBytes"]) / 1_073_741_824;
    return {
      attribution: toStr(record?.["attribution"]),
      billedEventCount: toNumber(record?.["billedEventCount"]),
      queryCount: toNumber(record?.["queryCount"]),
      totalBilledGiB,
      estimatedBilledCostUsd: toNumber(record?.["estimatedBilledCostUsd"]),
      sampleContext: sampleContext == null ? null : toStr(sampleContext),
    };
  });
}
