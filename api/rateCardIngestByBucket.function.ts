import { resolveTimeRange, runDqlWithRetry, toNumber, toStr, timeframeInputFailure } from "./lib/dql";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { resolveRateCard } from "./rateCard";
import { ingestRateByEventTypeDql, typeRatesOf, type TypeRates } from "./lib/typeRates";

// Requested directly by the user: replaces "Scan Volume by Table" on Rate Card
// Validation. Same real Document-service/live-rate-card, bucket-lookup pattern as
// api/rateCardRetainByBucket.function.ts, adapted for Ingest events — unlike Retain
// events (daily snapshots, requiring the takeFirst-per-day trick there), Ingest billing
// events are independent per-period deltas (same real fact already established in
// api/overviewIngestQueryByDataType.function.ts), so a direct sum() is safe here.
//
// R3: each event is priced at its own data type's ingest rate (event.type, api/lib/typeRates.ts).
// billed_bytes only, so Traces / Metrics ingest stay $0 in this legacy function (F15);
// overviewBucketCost carries their billable figures and replaces this function in R5.
function buildQuery(rates: TypeRates): string {
  return `fetch dt.system.events
| filter event.kind == "BILLING_USAGE_EVENT"
| filter matchesValue(event.type, "*Ingest*")
| dedup event.id
| fieldsAdd billedGiB = toDouble(billed_bytes) / 1073741824.0
| fieldsAdd costUsd = billedGiB * ${ingestRateByEventTypeDql(rates)}
| summarize {totalBilledGiB = sum(billedGiB), estimatedCostUsd = sum(costUsd)}, by:{bucketName = usage.bucket}
| lookup [
    fetch dt.system.buckets
    | fields name, dt.system.table, retention_days
  ], sourceField: bucketName, lookupField: name
| sort estimatedCostUsd desc`;
}

export interface IngestByBucketRow {
  bucketName: string;
  tableType: string | null;
  retentionDays: number | null;
  totalBilledGiB: number;
  estimatedCostUsd: number;
}

export default async function (payload: unknown = undefined): Promise<IngestByBucketRow[] | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const rateCard = await resolveRateCard();
  const result = await runDqlWithRetry(
    buildQuery(typeRatesOf(rateCard)),
    resolveTimeRange(payload)
  );
  return result.records.map((record) => ({
    bucketName: toStr(record?.["bucketName"]),
    // The `lookup` command prefixes joined fields with the "lookup." alias by default
    // (confirmed empirically in overviewCostByBucket.function.ts / rateCardRetainByBucket.function.ts).
    tableType: (record?.["lookup.dt.system.table"] as string | undefined) ?? null,
    retentionDays:
      record?.["lookup.retention_days"] != null
        ? toNumber(record["lookup.retention_days"])
        : null,
    totalBilledGiB: toNumber(record?.["totalBilledGiB"]),
    estimatedCostUsd: toNumber(record?.["estimatedCostUsd"]),
  }));
}
