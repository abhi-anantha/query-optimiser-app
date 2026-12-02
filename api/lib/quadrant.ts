// Quadrant Build Plan Q12 — the one, shared Cost × Effort quadrant predicate and
// centred-mean axis math decided in Q11 (Quadrant_Architecture v1.3 §2.3). Every
// surface (KPI row, queue, map) must read `AssetWorkspaceRow.quadrant` — computed
// once here, during assetWorkspaceSummary.function.ts's own aggregation — never
// recompute quadrant membership anywhere else (including in the UI).

export type QuadrantLabel = "act_now" | "plan_and_fund" | "quick_win" | "deprioritise";

export interface AxisMetadata {
  mean: number;
  rangeMin: number;
  rangeMax: number;
  /** "degenerate_zero_variance": every value on this axis is identical (or there were
   * no values at all) — the centred-mean span would be 0, so a fixed ±1 fallback span
   * is used instead so the axis range stays well-defined. Every asset then sits
   * exactly at the mean on this axis, meaning this axis contributes no left/right (or
   * top/bottom) discrimination — the real, honest tie rule (§2.3.5/Q12 Step 4) still
   * applies: exactly-on-mean counts as the LOW side, never HIGH. */
  status: "ok" | "degenerate_zero_variance";
}

/** Q11 §2.3.5's log-exposure transform: `L(v) = ln(max(v, 0.25))`. A $0 real cost is
 * kept (never dropped), floored at 0.25 rather than producing -Infinity. */
export function exposureLog(costUsd: number): number {
  return Math.log(Math.max(costUsd, 0.25));
}

/** Centred-mean axis rule (Q11 §2.3.5): the axis range is symmetric around the real
 * mean of `values`, using the larger of the two one-sided distances (mean-to-min,
 * max-to-mean) as the span — so the mean sits exactly at the 50% position and every
 * real value stays inside the range. Deliberately avoids `Math.min(...values)` /
 * `Math.max(...values)` — spreading a large array into call arguments is the exact
 * stack-overflow pattern Q11 found and fixed elsewhere (api/lib/queryId.ts,
 * documentCostCensus.ts, integrationCostCensus.ts); this uses a manual reduce
 * instead, with no ceiling on array size. */
export function centredMeanAxis(values: number[]): AxisMetadata {
  if (values.length === 0) {
    return { mean: 0, rangeMin: -1, rangeMax: 1, status: "degenerate_zero_variance" };
  }
  let sum = 0;
  let min = values[0];
  let max = values[0];
  for (const v of values) {
    sum += v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const mean = sum / values.length;
  const span = Math.max(mean - min, max - mean);
  if (span === 0) {
    return { mean, rangeMin: mean - 1, rangeMax: mean + 1, status: "degenerate_zero_variance" };
  }
  return { mean, rangeMin: mean - span, rangeMax: mean + span, status: "ok" };
}

/** The one, shared Act Now predicate (Q11 §2.3.5, Q12 Step 4). "High" on either axis
 * is a STRICT `>`/`<` comparison against that axis's own mean — an asset sitting
 * exactly on a divider is therefore never "high" on that axis (the stated, consistent
 * tie rule), landing it on the low/right or low/bottom side instead. Low effort is on
 * the right, matching Q11's own axis orientation: Act Now = high cost AND low effort. */
export function assignQuadrant(
  costUsd: number,
  effortCount: number,
  exposureMean: number,
  effortMean: number
): QuadrantLabel {
  const highCost = exposureLog(costUsd) > exposureMean;
  const lowEffort = effortCount < effortMean;
  if (highCost && lowEffort) return "act_now";
  if (highCost && !lowEffort) return "plan_and_fund";
  if (!highCost && lowEffort) return "quick_win";
  return "deprioritise";
}
