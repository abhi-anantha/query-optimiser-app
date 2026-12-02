import type { QuadrantLabel } from "../types/assetWorkspace";

/** "Assets shown" choice on the Quadrant tab: the N costliest assets of each quadrant,
 * or every asset. */
export type QuadrantShownLimit = number | "all";

export const QUADRANT_SHOWN_OPTIONS: number[] = [5, 10, 25];
export const DEFAULT_QUADRANT_SHOWN_LIMIT: QuadrantShownLimit = 10;

interface ShownRow {
  quadrant: QuadrantLabel | null;
  actualAssetCostUsd: number;
}

/** A view filter only: within each quadrant label, the `limit` costliest rows; the
 * union is returned in input order. A global Top N would fill with high-cost assets
 * and leave the low-cost quadrants empty. Rows without a quadrant are dropped. Never
 * re-labels a row, and never changes the population the axes are derived from. */
export function selectShownQuadrantRows<T extends ShownRow>(rows: T[], limit: QuadrantShownLimit): T[] {
  const mapped = rows.filter((row) => row.quadrant !== null);
  if (limit === "all") return mapped;
  const byQuadrant = new Map<QuadrantLabel, T[]>();
  for (const row of mapped) {
    const label = row.quadrant as QuadrantLabel;
    const group = byQuadrant.get(label) ?? [];
    group.push(row);
    byQuadrant.set(label, group);
  }
  const shown = new Set<T>();
  for (const group of byQuadrant.values()) {
    // Array.prototype.sort is stable, so equal costs keep their input order.
    [...group]
      .sort((a, b) => b.actualAssetCostUsd - a.actualAssetCostUsd)
      .slice(0, limit)
      .forEach((row) => shown.add(row));
  }
  return mapped.filter((row) => shown.has(row));
}
