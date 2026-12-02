import { resolveTimeRange, runDqlWithRetry, toNumber, toStr, timeframeInputFailure } from "./lib/dql";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { resolveRateCard } from "./rateCard";
import { queryRateByTableDql, typeRatesOf, type TypeRates } from "./lib/typeRates";

// R3: the estimate uses the Query rate of the table's data type (api/lib/typeRates.ts); the
// existing metrics/events $0 rule is unchanged.
function buildQuery(rates: TypeRates): string {
  return `fetch dt.system.query_executions
| filter status == "SUCCEEDED"
| fieldsAdd scannedGiB = toDouble(scanned_bytes.on_demand) / 1073741824.0
// Phase 26d: real, live billing-event evidence (api/lib/billableTable.ts) found
// "events" table rows are also almost never separately billed at their typical
// volume, the same real pattern already established for "metrics" — extended the
// same $0 treatment so this attribution's dollar totals don't overstate real cost.
| fieldsAdd estimatedCostUsd = if(table == "metrics" or table == "events", 0.0, else: scannedGiB * ${queryRateByTableDql(rates)})
| fieldsAdd attribution = if(client.application_context == "dynatrace.notebooks", "Notebook",
    else: if(client.application_context == "dynatrace.dashboards", "Dashboard",
    else: if(contains(client.internal_service_context, "anomaly-detector"), "Anomaly Detector",
    else: if(contains(client.internal_service_context, "mcp"), "MCP",
    else: if(contains(client.internal_service_context, "workflow") or contains(client.application_context, "workflow"), "Workflow",
    else: if(isNotNull(client.internal_service_context), replaceString(replaceString(client.internal_service_context, "dt.", ""), "dynatrace.", ""),
    else: if(isNotNull(client.application_context), replaceString(replaceString(client.application_context, "dt.", ""), "dynatrace.", ""),
    else: if(query_pool == "API", "API",
    else: "Other"))))))))
| summarize executionCount = count(), totalScannedOnDemandBytes = sum(scanned_bytes.on_demand), estimatedCostUsd = sum(estimatedCostUsd), sampleContext = takeFirst(if(isNotNull(client.internal_service_context), client.internal_service_context, else: client.application_context)), by:{attribution}
| sort estimatedCostUsd desc`;
}

export interface ServiceAppBreakdownRow {
  attribution: string;
  executionCount: number;
  totalScannedOnDemandBytes: number;
  estimatedCostUsd: number;
  sampleContext: string | null;
}

export default async function (payload: unknown = undefined): Promise<ServiceAppBreakdownRow[] | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const rateCard = await resolveRateCard();
  const result = await runDqlWithRetry(buildQuery(typeRatesOf(rateCard)), resolveTimeRange(payload));

  return result.records.map((record) => {
    const sampleContext = record?.["sampleContext"];
    return {
      attribution: toStr(record?.["attribution"]),
      executionCount: toNumber(record?.["executionCount"]),
      totalScannedOnDemandBytes: toNumber(record?.["totalScannedOnDemandBytes"]),
      estimatedCostUsd: toNumber(record?.["estimatedCostUsd"]),
      sampleContext: sampleContext == null ? null : toStr(sampleContext),
    };
  });
}
