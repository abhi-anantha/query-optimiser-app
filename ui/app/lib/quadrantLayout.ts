import type { QuadrantLabel } from "../types/assetWorkspace";

/** Q14 — the plot half a mark belongs to, read from its backend quadrant label (never
 * recomputed from the values, so a mark always sits on the side its label names):
 * act_now = high cost / low effort, plan_and_fund = high cost / high effort,
 * quick_win = low cost / low effort, deprioritise = low cost / high effort. */
export function quadrantHalves(label: QuadrantLabel): { highCost: boolean; highEffort: boolean } {
  switch (label) {
    case "act_now":
      return { highCost: true, highEffort: false };
    case "plan_and_fund":
      return { highCost: true, highEffort: true };
    case "quick_win":
      return { highCost: false, highEffort: false };
    case "deprioritise":
      return { highCost: false, highEffort: true };
  }
}

/** Same transform as api/lib/quadrant.ts (not importable from the UI). Used only to
 * place a mark WITHIN its half and for display; the half itself comes from the label. */
export function exposureLog(costUsd: number): number {
  return Math.log(Math.max(costUsd, 0.25));
}

function clamp01(v: number): number {
  return Math.min(Math.max(v, 0), 1);
}

/** Step 3 — the two-part scale (min/mean/max), applied identically on both axes. The
 * caller picks the half (`isHigh`, from the row's quadrant label); this returns t in
 * [0,1], the normalised distance from the divider (0 = at the mean, 1 = at min/max; a
 * value on the other side of the mean clamps to 0). Zero-span guards are defensive only. */
export function twoPartT(value: number, min: number, mean: number, max: number, isHigh: boolean): number {
  const span = isHigh ? max - mean : mean - min;
  const dist = isHigh ? value - mean : mean - value;
  return span > 0 ? clamp01(dist / span) : 0;
}

// Reserved band at the top of the Deprioritise half (t from the divider): no-finding
// assets costing more than the cost divider, placed by cost rank in [0, BAND_T]; the
// rest of the half starts after BAND_GAP_T.
export const BAND_T = 0.45;
export const BAND_GAP_T = 0.04;
// Band assets' own effort-axis spread (t from the vertical divider, in the high-effort
// half): [BAND_X_MIN_T, BAND_X_MIN_T + BAND_X_SPAN_T].
export const BAND_X_MIN_T = 0.05;
export const BAND_X_SPAN_T = 0.55;
const GOLDEN_FRACTION = 0.618034;

/** The row fields the cost-axis placement reads. */
export interface CostAxisRow {
  id: string;
  quadrant: QuadrantLabel;
  recommendationCount: number;
  actualAssetCostUsd: number;
}

/** A band asset: Deprioritise, no findings, and cost above the cost divider (`costMean`,
 * log space), which the plain two-part scale would clamp onto the divider. */
export function isBandAsset(row: CostAxisRow, costMean: number): boolean {
  return (
    row.quadrant === "deprioritise" &&
    row.recommendationCount === 0 &&
    exposureLog(row.actualAssetCostUsd) > costMean
  );
}

/** Band t by cost rank (dense, descending): the most expensive at 0, the cheapest at
 * BAND_T, evenly spaced; equal costs share t. Only band assets are in the map. */
export function bandTById(rows: readonly CostAxisRow[], costMean: number): Map<string, number> {
  const band = rows
    .filter((row) => isBandAsset(row, costMean))
    .sort((a, b) => b.actualAssetCostUsd - a.actualAssetCostUsd || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const distinct: number[] = [];
  for (const row of band) {
    if (distinct.length === 0 || distinct[distinct.length - 1] !== row.actualAssetCostUsd) {
      distinct.push(row.actualAssetCostUsd);
    }
  }
  const tById = new Map<string, number>();
  let rank = 0;
  for (const row of band) {
    while (distinct[rank] !== row.actualAssetCostUsd) rank++;
    tById.set(row.id, distinct.length > 1 ? (BAND_T * rank) / (distinct.length - 1) : 0);
  }
  return tById;
}

/** Band x t by cost rank (descending, ties by id; one rank per asset): a golden-ratio
 * zig-zag over [BAND_X_MIN_T, BAND_X_MIN_T + BAND_X_SPAN_T], so neighbours in rank are
 * not vertically aligned. Depends only on rank. Only band assets are in the map. */
export function bandXTById(rows: readonly CostAxisRow[], costMean: number): Map<string, number> {
  const band = rows
    .filter((row) => isBandAsset(row, costMean))
    .sort((a, b) => b.actualAssetCostUsd - a.actualAssetCostUsd || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const xtById = new Map<string, number>();
  band.forEach((row, rank) => xtById.set(row.id, bandXT(rank)));
  return xtById;
}

/** The band x t for one cost rank (0 = most expensive). */
export function bandXT(rank: number): number {
  const frac = (rank * GOLDEN_FRACTION) % 1;
  return BAND_X_MIN_T + BAND_X_SPAN_T * frac;
}

/** A non-band Deprioritise t, squeezed below the band into [BAND_T + BAND_GAP_T, 1]
 * when the band is non-empty; unchanged otherwise. */
export function remapBelowBand(t: number, bandNonEmpty: boolean): number {
  if (!bandNonEmpty) return t;
  const start = BAND_T + BAND_GAP_T;
  return start + clamp01(t) * (1 - start);
}

/** Cost-axis t for one row: band rank for band assets, the remapped true-cost t for the
 * other Deprioritise assets, the plain two-part scale for every other quadrant. `band`
 * is `bandTById` over the FULL eligible population. */
export function costAxisT(
  row: CostAxisRow,
  costMin: number,
  costMean: number,
  costMax: number,
  band: ReadonlyMap<string, number>
): number {
  const bandT = band.get(row.id);
  if (bandT !== undefined) return bandT;
  const highCost = quadrantHalves(row.quadrant).highCost;
  const t = twoPartT(exposureLog(row.actualAssetCostUsd), costMin, costMean, costMax, highCost);
  return row.quadrant === "deprioritise" ? remapBelowBand(t, band.size > 0) : t;
}

export interface CollisionBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface CollisionItem {
  id: string;
  /** Centre, in px. */
  x: number;
  y: number;
  /** Radius, in px. */
  r: number;
  /** Where the centre may go (e.g. the mark's own quadrant half, inset). */
  bounds: CollisionBounds;
}

export interface CollisionOptions {
  /** Minimum edge-to-edge gap between two marks, px. */
  gap?: number;
  /** Hard cap on relaxation sweeps. */
  maxIterations?: number;
  /** "x": separate overlapping pairs by moving x only (y is never changed by the pass;
   * on equal x the lower id goes left). Default "both": push along the centre line. */
  axis?: "both" | "x";
}

export interface CollisionResult {
  positions: Map<string, { x: number; y: number }>;
  /** Pairs still overlapping (centre distance < r1 + r2) after the pass: non-zero only
   * when a crowd cannot fit inside its bounds. */
  overlapCount: number;
  /** Those pairs' ids (each pair in sorted id order). */
  overlapPairs: Array<[string, string]>;
  /** Largest distance any centre moved, px. */
  maxDisplacement: number;
}

const DEFAULT_GAP_PX = 1;
const DEFAULT_MAX_ITERATIONS = 300;
// A sweep whose largest correction is below this is treated as converged.
const CONVERGED_PX = 1e-4;
// Pushed slightly past the target so float rounding never leaves a pair a hair short.
const PUSH_SLACK_PX = 1e-3;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

function clampInto(v: number, min: number, max: number): number {
  if (max < min) return (min + max) / 2;
  return Math.min(Math.max(v, min), max);
}

/** Candidate pairs (i < j, both ascending) whose centres are within `reach` on both
 * axes, via a uniform grid. Deterministic: the order depends only on positions. */
function candidatePairs(xs: number[], ys: number[], reach: number): Array<[number, number]> {
  const cell = Math.max(reach, 1);
  const grid = new Map<string, number[]>();
  const keyOf = (cx: number, cy: number) => `${cx},${cy}`;
  for (let i = 0; i < xs.length; i++) {
    const k = keyOf(Math.floor(xs[i] / cell), Math.floor(ys[i] / cell));
    const list = grid.get(k);
    if (list) list.push(i);
    else grid.set(k, [i]);
  }
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < xs.length; i++) {
    const cx = Math.floor(xs[i] / cell);
    const cy = Math.floor(ys[i] / cell);
    const near: number[] = [];
    for (let gx = cx - 1; gx <= cx + 1; gx++) {
      for (let gy = cy - 1; gy <= cy + 1; gy++) {
        const list = grid.get(keyOf(gx, gy));
        if (list) for (const j of list) if (j > i) near.push(j);
      }
    }
    near.sort((a, b) => a - b);
    for (const j of near) pairs.push([i, j]);
  }
  return pairs;
}

/** Q14 — deterministic px-space collision pass. Items are processed in a stable order
 * (by id); every overlapping pair (centre distance < r1 + r2 + gap) is pushed apart
 * along the line between the centres, each by half the shortfall (the other takes the
 * rest when one is held by its bounds), and every centre is kept inside its own bounds.
 * Sweeps repeat until nothing moves or `maxIterations` is reached. Same input, same
 * output. A crowd that cannot fit keeps its remaining overlap (counted, never hidden).
 * With `axis: "x"` pairs are pushed apart horizontally only, so y keeps its meaning. */
export function resolveCollisions(items: CollisionItem[], options: CollisionOptions = {}): CollisionResult {
  const gap = options.gap ?? DEFAULT_GAP_PX;
  const maxIterations = options.maxIterations ?? DEFAULT_MAX_ITERATIONS;
  const xOnly = options.axis === "x";
  const sorted = [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const n = sorted.length;
  const xs = sorted.map((it) => clampInto(it.x, it.bounds.minX, it.bounds.maxX));
  const ys = sorted.map((it) => clampInto(it.y, it.bounds.minY, it.bounds.maxY));
  let maxR = 0;
  for (const it of sorted) maxR = Math.max(maxR, it.r);
  const reach = 2 * maxR + gap;

  const moveTo = (k: number, x: number, y: number) => {
    const b = sorted[k].bounds;
    xs[k] = clampInto(x, b.minX, b.maxX);
    ys[k] = clampInto(y, b.minY, b.maxY);
  };

  for (let iter = 0; iter < maxIterations; iter++) {
    let worst = 0;
    for (const [i, j] of candidatePairs(xs, ys, reach)) {
      const need = sorted[i].r + sorted[j].r + gap;
      const dx = xs[j] - xs[i];
      const dy = ys[j] - ys[i];
      if (Math.abs(dx) >= need || Math.abs(dy) >= need) continue;
      const d = Math.hypot(dx, dy);
      if (d >= need) continue;
      let ux: number;
      let uy: number;
      let shortfall: number;
      if (xOnly) {
        // Sideways only: widen |dx| to the x distance that clears `need` at this dy.
        ux = Math.abs(dx) > 1e-9 ? Math.sign(dx) : 1;
        uy = 0;
        shortfall = Math.sqrt(need * need - dy * dy) - Math.abs(dx) + PUSH_SLACK_PX;
      } else if (d < 1e-9) {
        // Coincident centres: a fixed direction from the pair's sorted indices.
        const angle = GOLDEN_ANGLE * (i * n + j + 1);
        ux = Math.cos(angle);
        uy = Math.sin(angle);
        shortfall = need - d + PUSH_SLACK_PX;
      } else {
        ux = dx / d;
        uy = dy / d;
        shortfall = need - d + PUSH_SLACK_PX;
      }
      worst = Math.max(worst, shortfall);
      const ix = xs[i];
      const iy = ys[i];
      const jx = xs[j];
      const jy = ys[j];
      moveTo(i, ix - (ux * shortfall) / 2, iy - (uy * shortfall) / 2);
      moveTo(j, jx + (ux * shortfall) / 2, jy + (uy * shortfall) / 2);
      // Whatever one side could not take (held by its bounds), the other takes.
      const gained = (xs[j] - xs[i] - (jx - ix)) * ux + (ys[j] - ys[i] - (jy - iy)) * uy;
      const rest = shortfall - gained;
      if (rest > 1e-9) {
        moveTo(j, xs[j] + ux * rest, ys[j] + uy * rest);
        const gained2 = (xs[j] - xs[i] - (jx - ix)) * ux + (ys[j] - ys[i] - (jy - iy)) * uy;
        const rest2 = shortfall - gained2;
        if (rest2 > 1e-9) moveTo(i, xs[i] - ux * rest2, ys[i] - uy * rest2);
      }
    }
    if (worst < CONVERGED_PX) break;
  }

  const positions = new Map<string, { x: number; y: number }>();
  let maxDisplacement = 0;
  for (let k = 0; k < n; k++) {
    positions.set(sorted[k].id, { x: xs[k], y: ys[k] });
    maxDisplacement = Math.max(maxDisplacement, Math.hypot(xs[k] - sorted[k].x, ys[k] - sorted[k].y));
  }
  const overlapPairs: Array<[string, string]> = [];
  for (const [i, j] of candidatePairs(xs, ys, reach)) {
    if (Math.hypot(xs[j] - xs[i], ys[j] - ys[i]) < sorted[i].r + sorted[j].r) {
      overlapPairs.push([sorted[i].id, sorted[j].id]);
    }
  }
  return { positions, overlapCount: overlapPairs.length, overlapPairs, maxDisplacement };
}
