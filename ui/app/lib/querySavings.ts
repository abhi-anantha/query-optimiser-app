import type { QueryItem } from "./queriesModel";
import type { AssetWorkspaceRow, QueryEvidencePattern } from "../types/assetWorkspace";
import { normalizeQueryText } from "./queryMatch";

export interface QuerySaving { usd: number; explanation: string }

/** Allocate the pattern estimate across full, matching billed query rows before user filters.
 * Incomplete previews never receive an allocation. The larger of pattern and matched-row cost
 * is the denominator so missing rows cannot inflate another row's share. */
type BilledRow = Pick<QueryItem, "id" | "assetId" | "assetType" | "appContext" | "queryText" | "queryTextTruncated" | "billedCost">;
type Pattern = Pick<QueryEvidencePattern, "patternText" | "saving" | "combinedCostUsd">;
type Asset = Pick<AssetWorkspaceRow, "hasActualCost"> & { queryEvidencePatterns: Pattern[] };

export function allocateQuerySavings(items: BilledRow[], assets: ReadonlyMap<string, Asset>): Map<string, QuerySaving> {
  const result = new Map<string, QuerySaving>();
  const byPattern = new Map<Pattern, { items: BilledRow[]; billed: number }>();
  const indexes = new Map<Asset, Map<string, Pattern>>();
  for (const item of items) {
    if (!item.queryText || item.queryTextTruncated) continue;
    const asset = assets.get(item.assetId) ?? (item.assetType === "App" && item.appContext ? assets.get(`not-attributable:${item.appContext}`) : undefined);
    if (!asset?.hasActualCost) continue;
    let index = indexes.get(asset);
    if (!index) {
      index = new Map(asset.queryEvidencePatterns.map((pattern) => [normalizeQueryText(pattern.patternText), pattern]));
      indexes.set(asset, index);
    }
    const match = index.get(normalizeQueryText(item.queryText));
    if (!match?.saving) continue;
    const bucket = byPattern.get(match) ?? { items: [], billed: 0 };
    bucket.items.push(item);
    bucket.billed += item.billedCost;
    byPattern.set(match, bucket);
  }
  for (const [pattern, bucket] of byPattern) {
    if (!pattern.saving) continue;
    const denominator = Math.max(bucket.billed, pattern.combinedCostUsd);
    for (const item of bucket.items) {
      const usd = denominator > 0 ? Math.min(item.billedCost, pattern.saving.usd * item.billedCost / denominator) : 0;
      result.set(item.id, { usd, explanation: pattern.saving.explanation + " Allocated by this row’s share of billed cost." });
    }
  }
  return result;
}
