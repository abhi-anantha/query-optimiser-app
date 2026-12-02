import { resolveTimeRange, runDqlWithRetry, toNumber, toStr, timeframeInputFailure } from "./lib/dql";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { resolveRateCard } from "./rateCard";
import { billedQueryCostDql, typeRatesOf, type TypeRates } from "./lib/typeRates";
import { buildSlugExtractionDql, SRC_SHAPE_FIELD_DQL } from "./lib/clientSourceParse";

// Quadrant Build Plan Q4c (2026-09-23), Part C1 — real, live-confirmed finding: Q4b's
// own "App-level queries" Asset Workspace section duplicated this file's sibling,
// attributionBilledServiceAppBreakdown.function.ts, exactly (identical billed cost for
// `dynatrace.logs`, `logs-events`, etc. — both classified the same real billing events).
// That section was removed (Q4c Part B); this file keeps the one genuinely new detail
// Q4b introduced — built-in-tool-view slugs (`logs-events`, `welcome`, ...) — as an
// ADDITIVE table in Attribution, per the user's explicit "remove nothing from
// Attribution" instruction. Reuses the exact shape-detection and slug-extraction DQL
// Q1c/Q4b already validated live (all four required cases passed) rather than writing a
// second parser.
//
// Real billing mechanism, same proven-safe pattern as every other census in this app:
// billing events (deduplicated by the real event.id) `lookup`ed into a small,
// pre-summarized query_executions subquery keyed by query_id. No `join` (crashes
// unconditionally on this platform — Q1c). No per-bucket fan-out risk (Q2a/Q2b):
// grouping stays at the real bucket granularity (slug) with no intervening join between
// the dedup and the final summarize.
// R3: billed cost is priced per billing event at its own data type's Query rate
// (event.type, api/lib/typeRates.ts), summed in the query.
function buildQuery(rates: TypeRates): string {
  return `fetch dt.system.events
| filter event.kind == "BILLING_USAGE_EVENT"
| filter matchesValue(event.type, "*Query*")
| dedup event.id
| lookup [
    fetch dt.system.query_executions
    | filter status == "SUCCEEDED"
    | ${SRC_SHAPE_FIELD_DQL}
    | parse client.source, "LD '/ui/' LD:app_type '/' STRING:raw_id"
    ${buildSlugExtractionDql("srcShape", "raw_id", "slug")}
    | filter isNotNull(slug)
    | summarize execCount = count(), by:{query_id, slug}
  ],
  sourceField: query_id,
  lookupField: query_id,
  executionOrder: leftFirst,
  prefix: "exec."
| filter isNotNull(exec.execCount)
| summarize billedEventCount = count(), totalBilledBytes = sum(billed_bytes),
    estimatedBilledCostUsd = sum(${billedQueryCostDql(rates)}), by:{exec.slug}
| sort totalBilledBytes desc`;
}

export interface BuiltInViewBreakdownRow {
  slug: string;
  billedEventCount: number;
  totalBilledGiB: number;
  estimatedBilledCostUsd: number;
}

export default async function (payload: unknown = undefined): Promise<BuiltInViewBreakdownRow[] | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const timeRange = resolveTimeRange(payload);
  const rateCard = await resolveRateCard();
  const result = await runDqlWithRetry(buildQuery(typeRatesOf(rateCard)), timeRange);

  return result.records.map((rawRecord) => {
    const record = rawRecord as Record<string, unknown>;
    const totalBilledGiB = toNumber(record["totalBilledBytes"]) / 1073741824;
    return {
      slug: toStr(record["exec.slug"]),
      billedEventCount: toNumber(record["billedEventCount"]),
      totalBilledGiB,
      estimatedBilledCostUsd: toNumber(record["estimatedBilledCostUsd"]),
    };
  });
}
