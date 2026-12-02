// Adds the results of several slices of one window into the result of the whole window (pure).
//
// A row is one query text x asset x user x data type x table, keyed by `queryKey`, and its executions,
// billed GiB and billed cost are plain sums over the billing events in its slice, so the same row in two
// slices adds up to the row of the two slices together. Text and resolution fields describe the query, not
// the slice: they are taken from the first slice that has them. `totals.rows` counts distinct rows, so it is
// recounted after the merge, not added.
import type { QueriesBilledResult, QueriesBilledRow } from "../types/queriesBilled";

function betterText(kept: QueriesBilledRow, other: QueriesBilledRow): QueriesBilledRow {
  if (kept.rolledUp) return kept;
  const needsText = kept.queryText === null && other.queryText !== null;
  const needsResolution = kept.realQueryCandidateCount === undefined && other.realQueryCandidateCount !== undefined;
  if (!needsText && !needsResolution) return kept;
  return {
    ...kept,
    ...(needsText ? { queryText: other.queryText, queryTextTruncated: other.queryTextTruncated, textKey: other.textKey, table: other.table ?? kept.table } : {}),
    ...(needsResolution
      ? {
          realQueryStatus: other.realQueryStatus,
          realQueryCandidateCount: other.realQueryCandidateCount,
          realQueryPreview: other.realQueryPreview,
          realQueryPreviewTruncated: other.realQueryPreviewTruncated,
        }
      : {}),
  };
}

/** `slices` are in any order; `window` is the whole window the result stands for. */
export function mergeQueriesBilled(slices: readonly QueriesBilledResult[], window: { from: string; to: string }): QueriesBilledResult {
  const byKey = new Map<string, QueriesBilledRow>();
  for (const slice of slices) {
    for (const row of slice.rows) {
      const kept = byKey.get(row.queryKey);
      if (!kept) {
        byKey.set(row.queryKey, { ...row });
        continue;
      }
      const merged = betterText(kept, row);
      byKey.set(row.queryKey, {
        ...merged,
        executions: kept.executions + row.executions,
        billedGiB: kept.billedGiB + row.billedGiB,
        billedCost: kept.billedCost + row.billedCost,
      });
    }
  }
  const rows = [...byKey.values()].sort((a, b) => b.billedCost - a.billedCost || b.billedGiB - a.billedGiB || b.executions - a.executions || (a.queryKey < b.queryKey ? -1 : 1));
  let billedGiB = 0;
  let billedCost = 0;
  for (const row of rows) {
    billedGiB += row.billedGiB;
    billedCost += row.billedCost;
  }
  const grail = slices.some((slice) => slice.truncatedBy === "grail");
  const response = rows.some((row) => row.rolledUp) || slices.some((slice) => slice.truncatedBy === "response");
  const truncatedBy = grail ? "grail" : response ? "response" : null;
  const stagesMs: Record<string, number> = {};
  let totalMs = 0;
  for (const slice of slices) {
    totalMs += slice.diagnostics?.totalMs ?? 0;
    for (const [stage, ms] of Object.entries(slice.diagnostics?.stagesMs ?? {})) stagesMs[stage] = (stagesMs[stage] ?? 0) + ms;
  }
  return {
    from: window.from,
    to: window.to,
    rows,
    totals: { rows: rows.length, billedGiB, billedCost },
    truncated: truncatedBy !== null,
    truncatedBy,
    limit: slices[0]?.limit ?? { maxResultRecords: 0, maxResponseBytes: 0 },
    diagnostics: { totalMs, stagesMs },
  };
}
