import { useMemo, useState } from "react";
import type { TrendByBucketRow } from "../types/overview";
import { useCachedAppFunction } from "./appFunctionCache";
import { enoughBaselineObservations, enoughWholeDays, previousPeriod, spendTotals, type BaselineMode } from "./trendPlanning";
import type { Slice } from "./windowSlices";

export function useTrendPlanning(
  timeframe: Slice, rows: TrendByBucketRow[] | undefined, selectedFailed: boolean
) {
  const [mode, setMode] = useState<BaselineMode>("halves");
  const [custom, setCustom] = useState<Slice | null>(null);
  const window = useMemo(() => mode === "previous" ? previousPeriod(timeframe) : mode === "custom" ? custom : null,
    [mode, custom, timeframe]);
  const valid = !!window && enoughWholeDays(window) && enoughWholeDays(timeframe);
  const result = useCachedAppFunction<TrendByBucketRow[]>({ name: "overviewComparisonTrend", data: window ?? {} }, { enabled: valid });
  let message: string | undefined;
  if (mode !== "halves") {
    if (!window) message = "Choose and apply a custom baseline in UTC.";
    else if (!valid) message = "The baseline and selected period each need at least four complete UTC days.";
    else if (result.isError) message = "The baseline could not be loaded.";
    else if (result.data?.length === 0) message = "No billing activity was found in this baseline.";
    else if (result.data && !enoughBaselineObservations(result.data, window)) message = "This baseline has billing activity on fewer than four complete UTC days.";
    else if (selectedFailed) message = "The selected period's daily billing data could not be loaded.";
    else if (rows?.length === 0) message = "No billing activity was found in the selected period.";
  }
  const baselineRows = valid && !message ? result.data : undefined;
  const totals = useMemo(() => baselineRows ? spendTotals(baselineRows) : undefined, [baselineRows]);
  return {
    baseline: { mode, onMode: setMode, custom, onCustom: setCustom, rows: baselineRows, selectedRows: rows, window, message,
      retry: valid && result.isError ? () => { void result.refetch().catch(() => undefined); } : undefined, loading: valid && (result.isLoading || !rows && !selectedFailed) },
    label: mode === "halves" ? "first half" : mode === "previous" ? "previous period" : "custom baseline",
    totals,
  };
}
