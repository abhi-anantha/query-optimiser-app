import { resolveTimeRange, runDqlWithRetry, toNumber, toStr, timeframeInputFailure } from "./lib/dql";
import type { InvalidInputFailure } from "./lib/inputValidation";

// Verbatim port of Master Notebook section "Overview — Scan/cost volume by table:
// logs/spans/traces/events/metrics". Queries dt.system.query_executions directly
// (not dt.system.events) — no lookup needed.
const QUERY = `fetch dt.system.query_executions
| summarize execCount = count(), totalScannedOnDemand = sum(scanned_bytes.on_demand), by:{table}
| sort totalScannedOnDemand desc`;

export interface ScanVolumeByTableRow {
  table: string;
  execCount: number;
  totalScannedOnDemandBytes: number;
}

export default async function (payload: unknown = undefined): Promise<ScanVolumeByTableRow[] | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const result = await runDqlWithRetry(QUERY, resolveTimeRange(payload));
  const rows = result.records.map((record) => ({
    table: toStr(record?.["table"]),
    execCount: toNumber(record?.["execCount"]),
    totalScannedOnDemandBytes: toNumber(record?.["totalScannedOnDemand"]),
  }));
  // Bug #3 fix (Step 4): exclude unlabeled + zero-scan rows — near-certainly
  // non-billable metadata/housekeeping executions with no query-cost meaning for this
  // view. A row with a real table label but zero scanned bytes (e.g. metrics/
  // smartscape queries, confirmed real in this tenant's live data) is kept — only rows
  // failing BOTH conditions are dropped.
  return rows.filter((row) => row.table !== "" || row.totalScannedOnDemandBytes !== 0);
}
