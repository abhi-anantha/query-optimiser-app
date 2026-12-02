export interface SavingScenario {
  usd: number;
  explanation: string;
}

export function bucketSaving(billed: number, emptyGiB: number, scannedGiB: number): SavingScenario {
  const share = scannedGiB > 0 ? Math.min(1, Math.max(0, emptyGiB / scannedGiB)) : 0;
  return { usd: billed * share, explanation: "Restrict the scan to historically matching buckets. The estimate prices the no-match GiB share at the group's average billed rate." };
}

export function refreshSaving(billed: number, billedRuns: number, flaggedRuns: number, windows: number, users: number): SavingScenario {
  // Keep six refreshes per user in every flagged half hour. A missing billed run may have been one of the retained runs.
  const excess = Math.max(0, Math.min(flaggedRuns, billedRuns) - 6 * Math.max(users, 1) * windows);
  return { usd: billedRuns > 0 && windows > 0 ? billed * excess / billedRuns : 0,
    explanation: "Assume a five-minute refresh per user in flagged half-hours. Price excess billed runs at the average cost per run." };
}

export function duplicateSaving(ownBilled: number, documentId: string, copies: string[]): SavingScenario {
  const additional = copies.length > 1 && copies.includes(documentId) && documentId !== copies[0];
  return { usd: additional ? ownBilled : 0, explanation: copies.length > 1
    ? "Retain the first document by stable ID. Assume additional copies can reuse its result and avoid their own billed scans."
    : "Several users of one document do not establish redundant runs. No saving is attributed." };
}

export function metricSaving(query: string, billed: number, minutes: number, rate: number): SavingScenario {
  // Only a single scalar summary has predictable cardinality. Multi-aggregation and grouped shapes need sizing.
  const scalar = /\|\s*summarize\s+(?:\w+\s*=\s*)?(?:count|sum|avg|min|max)\s*\([^()]*\)\s*$/i.test(query);
  if (!scalar) return { usd: 0, explanation: "Metric series cardinality is unknown. Size replacement metric ingest before attributing savings." };
  return { usd: Math.max(0, billed - Math.ceil(minutes) * rate),
    explanation: "Assume the scalar summary becomes one metric point per minute over the full window. Subtract ingest at the resolved metric rate." };
}

/** Scale the displayed patterns using the full, pre-display-limit total. */
export function capAssetSavings(estimate: number, billed: number, patterns: { saving?: SavingScenario }[]): number {
  const cap = Math.max(0, billed);
  if (estimate > cap) {
    for (const pattern of patterns) {
      if (pattern.saving && pattern.saving.usd > 0) {
        pattern.saving.usd *= cap / estimate;
        pattern.saving.explanation += " Limited to the asset’s measured billed cost.";
      }
    }
  }
  return Math.min(estimate, cap);
}

export function patternSaving(items: { findingType: string; queryText: string; groupKey?: string; saving?: SavingScenario }[]): SavingScenario {
  // Each type is an alternative intervention. Within it, one estimate per distinct billed group.
  const byType = new Map<string, Map<string, SavingScenario>>();
  for (const item of items) {
    if (!item.saving) continue;
    const groups = byType.get(item.findingType) ?? new Map<string, SavingScenario>();
    const key = JSON.stringify([item.queryText, item.groupKey ?? ""]);
    const prev = groups.get(key);
    if (!prev || item.saving.usd > prev.usd) groups.set(key, item.saving);
    byType.set(item.findingType, groups);
  }
  let best: SavingScenario | undefined;
  for (const groups of byType.values()) {
    const scenarios = [...groups.values()];
    const usd = scenarios.reduce((sum, item) => sum + item.usd, 0);
    const explanation = (scenarios.find((s) => s.usd > 0) ?? scenarios[0]).explanation;
    if (!best || usd > best.usd) best = { usd, explanation };
  }
  return best ?? { usd: 0, explanation: "The finding does not establish how many billed scans can be avoided." };
}
