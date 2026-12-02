import { resolveTimeRange, runDqlWithRetry, toNumber, toStr, timeframeInputFailure } from "./lib/dql";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { resolveRateCard } from "./rateCard";
import { billedQueryCostDql, typeRatesOf, type TypeRates } from "./lib/typeRates";

// Verbatim port of Master Notebook section "Overview — Exact billed cost by user,
// tenant-wide". No toDouble() in the source query — this is the aggregate-then-divide
// pattern (sum() first, divide after), which the architecture doc's own empirical test
// confirmed DQL already promotes to floating-point, unlike the divide-then-aggregate
// (per-row) pattern used elsewhere that genuinely needs toDouble(). Ported verbatim,
// with the limit narrowed below (Phase 9b, Step B3).
//
// Phase 9b, Step B3: limit reduced 50 -> 5, backend-side, per the explicit "Cost by
// User (Top 5)" request. Confirmed via a real grep this function has exactly one
// consumer (CostByUserChart.tsx via Overview.tsx), matching the established precedent
// (e.g. inventoryDashboardCost's own real `limit 10`) of enforcing an exact-N table's
// row cap server-side rather than only slicing client-side. `estimatedCostUsd` below
// is `totalBilledGiB * ` a SINGLE uniform rate for every row, so sorting by
// `totalBilledGiB desc` (below) and sorting by `estimatedCostUsd desc` (the chart's own
// display order) are order-equivalent — the DQL `limit 5` genuinely captures the real
// top 5 by cost, not an approximation.
//
// R3: the rate is no longer one uniform rate — each billing event is priced at its own data
// type's Query rate (event.type, api/lib/typeRates.ts) — so the top 5 is now ranked by that
// cost directly (identical to the GiB ranking while the rates are equal, e.g. public prices).
//
// R5 (U19): limit 5 -> 10 for the new Overview's "Top 10 users". The classic Overview's
// "Cost by User (Top 5)" chart shows the first 5 rows of this response.
const buildQuery = (rates: TypeRates) => `fetch dt.system.events
| filter event.kind == "BILLING_USAGE_EVENT"
| filter matchesValue(event.type, "*Query*")
| dedup event.id
| summarize totalBilledGiB = sum(billed_bytes) / 1073741824, estimatedCostUsd = sum(${billedQueryCostDql(rates)}), execCount = count(), by:{user.email}
| sort estimatedCostUsd desc, totalBilledGiB desc
| limit 10`;

export interface CostByUserRow {
  userEmail: string;
  totalBilledGiB: number;
  execCount: number;
  estimatedCostUsd: number;
}

// Phase 8d real gap found and fixed: this cost figure was previously computed
// client-side (ui/app/components/overview/CostByUserChart.tsx) using a hardcoded
// $0.0035/GiB constant — missed by Phase 8c's Step 2 sweep, which only grepped api/,
// not ui/app/. Promoted into the backend here (matching the established Bug #3
// precedent: "needed a dollar figure the backend doesn't return, should be promoted
// into the backend"), now reading the live, editable rate card like every other real
// cost calculation in this app.
export default async function (payload: unknown = undefined): Promise<CostByUserRow[] | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const rateCard = await resolveRateCard();
  const result = await runDqlWithRetry(buildQuery(typeRatesOf(rateCard)), resolveTimeRange(payload));
  return result.records.map((record) => {
    const totalBilledGiB = toNumber(record?.["totalBilledGiB"]);
    return {
      userEmail: toStr(record?.["user.email"]),
      totalBilledGiB,
      execCount: toNumber(record?.["execCount"]),
      estimatedCostUsd: toNumber(record?.["estimatedCostUsd"]),
    };
  });
}
