import { resolveTimeRange, runDqlWithRetry, toNumber, toStr, timeframeInputFailure, type TimeRange } from "./lib/dql";
import { billedExecutionsDql, BILLED_EXECUTION_COUNT_DQL } from "./lib/billedExecutions";
import type { InvalidInputFailure } from "./lib/inputValidation";

// Real bug fix: the "Partial coverage" scope-disclosure banners on the Recommendations
// tab (Missing Best Practices, Log-to-Metric Candidate) previously showed a HARDCODED
// percentage/count baked into the JSX as static text — a real, frozen snapshot from
// whatever this one tenant's numbers happened to be during an earlier investigation.
// That would be silently wrong on any other tenant, and would go stale on this same
// tenant as more data accumulates. This function computes the same real coverage
// figures live, scoped by the exact same `status == "SUCCEEDED"` filter each of those
// two checks itself uses (confirmed via api/recommendationsMissingBestPractices.function.ts
// and api/recommendationsLogToMetricCandidate.function.ts), so the claim "X% of
// successful query executions" is always true for whatever tenant/timeframe is live —
// not specific to any one tenant or captured moment in time.
const buildQuery = (range: TimeRange) => `${billedExecutionsDql(range)}
| summarize execCount = ${BILLED_EXECUTION_COUNT_DQL}, by:{table}`;

export interface TableCoverageRow {
  table: string;
  execCount: number;
}

export interface TableCoverageResult {
  totalSuccessfulExecutions: number;
  logsExecutions: number;
  logsAndSpansExecutions: number;
}

export default async function (payload: unknown = undefined): Promise<TableCoverageResult | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const range = resolveTimeRange(payload);
  const result = await runDqlWithRetry(buildQuery(range), range);
  const rows: TableCoverageRow[] = result.records.map((record) => ({
    table: toStr(record?.["table"]),
    execCount: toNumber(record?.["execCount"]),
  }));

  const totalSuccessfulExecutions = rows.reduce((sum, row) => sum + row.execCount, 0);
  const logsExecutions = rows
    .filter((row) => row.table === "logs")
    .reduce((sum, row) => sum + row.execCount, 0);
  const logsAndSpansExecutions = rows
    .filter((row) => row.table === "logs" || row.table === "spans")
    .reduce((sum, row) => sum + row.execCount, 0);

  return { totalSuccessfulExecutions, logsExecutions, logsAndSpansExecutions };
}
