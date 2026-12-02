import { resolveTimeRange, runDqlWithRetry, toNumber, toStr, timeframeInputFailure } from "./lib/dql";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { resolveRateCard } from "./rateCard";
import { billedQueryCostDql, typeRatesOf, type TypeRates } from "./lib/typeRates";

// Verbatim port of Master Notebook section "Inventory — Top N costliest query_ids".
// No join — unbounded-safe by construction, scale-safe regardless of tenant volume.
// Bug #5 fix (Phase 5a, Step 2): timeframe applied via runDql's defaultTimeframeStart/
// End, not an inline filter — this function had never received the Phase 4 Bug1
// timeframe-wiring fix that was applied to every Overview function.
// R3: billed cost priced per billing event at its own data type's Query rate (event.type); the
// top 200 is ranked by that cost (identical to ranking by GiB while the rates are equal).
const buildQuery = (rates: TypeRates) => `fetch dt.system.events
| filter event.kind == "BILLING_USAGE_EVENT"
| filter matchesValue(event.type, "*Query*")
| dedup event.id
| summarize billedGiB = sum(billed_bytes) / 1073741824, billedCostUsd = sum(${billedQueryCostDql(rates)}), by:{query_id}
| sort billedCostUsd desc, billedGiB desc
| limit 200`;

export interface TopQueryIdRow {
  queryId: string;
  billedGiB: number;
  estimatedCostUsd: number;
}

// Phase 8d real gap found and fixed: this cost figure was previously computed
// client-side (ui/app/components/inventory/InventorySummaryCard.tsx) using a
// hardcoded $0.0035/GiB constant — missed by Phase 8c's Step 2 sweep, which only
// grepped api/, not ui/app/. Promoted into the backend here, now reading the live,
// editable rate card like every other real cost calculation in this app.
export default async function (payload: unknown = undefined): Promise<TopQueryIdRow[] | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const rateCard = await resolveRateCard();
  const result = await runDqlWithRetry(buildQuery(typeRatesOf(rateCard)), resolveTimeRange(payload));
  return result.records.map((record) => {
    const billedGiB = toNumber(record?.["billedGiB"]);
    return {
      queryId: toStr(record?.["query_id"]),
      billedGiB,
      estimatedCostUsd: toNumber(record?.["billedCostUsd"]),
    };
  });
}
