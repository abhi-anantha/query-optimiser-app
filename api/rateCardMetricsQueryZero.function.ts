import { resolveTimeRange, runDqlWithRetry, toNumber, timeframeInputFailure } from "./lib/dql";
import type { InvalidInputFailure } from "./lib/inputValidation";

// Verbatim port of Master Notebook section "Rate Card — Confirm Metrics-Query is
// genuinely $0" — the sanity check backing the app-wide rule that Metrics/timeseries
// DQL is billed as "Included in Ingest & Process", never the $0.0035/GiB Query rate
// (Technical Gotchas; enforced in the Recommendations/Governance cost columns since
// Phase 7a). The notebook's own inline `filter timestamp > now() - 30d` is dropped —
// timeframe applied via runDql's defaultTimeframeStart/End instead, per this app's
// standing pattern (App Functions have no implicit timeframe).
const QUERY = `fetch dt.system.query_executions
| filter table == "metrics"
| summarize execCount = count(), totalScannedOnDemand = sum(scanned_bytes.on_demand)`;

export interface MetricsQueryZeroCheckRow {
  execCount: number;
  totalScannedOnDemandGiB: number;
  isZero: boolean;
}

export default async function (
  payload: unknown = undefined
): Promise<MetricsQueryZeroCheckRow | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const result = await runDqlWithRetry(QUERY, resolveTimeRange(payload));
  const record = result.records[0];
  const totalScannedOnDemandGiB = toNumber(record?.["totalScannedOnDemand"]) / 1073741824;
  return {
    execCount: toNumber(record?.["execCount"]),
    totalScannedOnDemandGiB,
    isZero: totalScannedOnDemandGiB === 0,
  };
}
