import { resolveTimeRange, runDqlWithRetry, toNumber, toStr, timeframeInputFailure } from "./lib/dql";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { runAdaptive } from "./lib/adaptiveSlices";
import { resolveRateCard } from "./rateCard";
import { resolveAppSettings } from "./appSettings";
import {
  DATA_TYPE_FIELD_DQL,
  ingestRateByEventTypeDql,
  queryRateByEventTypeDql,
  typeRatesOf,
  type TypeRates,
} from "./lib/typeRates";
import { fetchTraceMetricRecords } from "./lib/traceMetricIngest";
import { aggregateTraceMetricIngest, type TraceMetricIngest } from "./lib/ingestBillable";

// Verbatim port of Master Notebook section "Overview — Ingest vs. Query cost, by data type".
// Query/Ingest billing events are independent per-period deltas, so a direct sum() is safe here
// (unlike Retain events, which are snapshots — see overviewRetainByDataType.function.ts).
//
// Phase 8c: rates interpolated from the live, editable rate card, not hardcoded.
//
// R3: every row is priced at its own data type's rate (api/lib/typeRates.ts): Logs, Events,
// Traces, Metrics; "Other" (e.g. DEM query) keeps the Logs rate it had before R3. The Query
// rows' logic is otherwise unchanged. Traces and Metrics "Ingest & Process" carry no
// billed_bytes (F15), so their rows are replaced by the billable quantities of
// api/lib/traceMetricIngest.ts (R0-b rules, DPS-confirmed): Traces in GiB, Metrics in DATA
// POINTS (`unit`, `billableQuantity`; `totalBilledGiB` is 0 for Metrics, which has no bytes).
function buildQuery(rates: TypeRates): string {
  return `fetch dt.system.events
| filter event.kind == "BILLING_USAGE_EVENT"
| filter matchesValue(event.type, "*Ingest*") or matchesValue(event.type, "*Query*")
| dedup event.id
| ${DATA_TYPE_FIELD_DQL}
| fieldsAdd costType = if(matchesValue(event.type, "*Query*"), "Query", else: "Ingest & Process")
| fieldsAdd ratePerGiB = if(costType == "Query", ${queryRateByEventTypeDql(rates)},
    else: ${ingestRateByEventTypeDql(rates)})
| fieldsAdd billedGiB = toDouble(billed_bytes) / 1073741824.0
| fieldsAdd estimatedCostUsd = billedGiB * ratePerGiB
| summarize totalBilledGiB = sum(billedGiB), estimatedCostUsd = sum(estimatedCostUsd), count = count(),
    by:{dataType, costType}
| sort dataType, costType`;
}

/** A slice is never cut below this (a day holds a full cycle of billing events). */
const MIN_SLICE_MS = 24 * 60 * 60 * 1000;

type Rec = Record<string, unknown> | null;

/** Adds the by-type sums of several slices of one window (a single slice passes through unchanged, in query order). */
function sumByDataType(records: Rec[]): Rec[] {
  const byKey = new Map<string, Record<string, unknown>>();
  for (const record of records) {
    if (!record) continue;
    const key = `${toStr(record["dataType"])}\u0000${toStr(record["costType"])}`;
    const sum = byKey.get(key);
    if (!sum) {
      byKey.set(key, { ...record });
      continue;
    }
    for (const field of ["totalBilledGiB", "estimatedCostUsd", "count"]) sum[field] = toNumber(sum[field]) + toNumber(record[field]);
  }
  return [...byKey.values()].sort((a, b) => toStr(a["dataType"]).localeCompare(toStr(b["dataType"])) || toStr(a["costType"]).localeCompare(toStr(b["costType"])));
}

export interface IngestQueryByDataTypeRow {
  dataType: string;
  costType: string;
  totalBilledGiB: number;
  estimatedCostUsd: number;
  count: number;
  /** R3: unit of `billableQuantity` ("data points" for Metrics ingest, else "GiB"). */
  unit: "GiB" | "data points";
  /** R3: the billable quantity the cost is priced on. */
  billableQuantity: number;
  /** R3: ingested but included in Full-Stack Monitoring (Traces GiB / Metrics data points). */
  includedQuantity: number;
}

/** Pure: replaces the Traces / Metrics ingest rows with the billable figures (unit-tested). */
export function applyTraceMetricIngest(
  rows: IngestQueryByDataTypeRow[],
  traceMetric: TraceMetricIngest,
  rates: TypeRates
): IngestQueryByDataTypeRow[] {
  const out = rows.filter((r) => !(r.costType === "Ingest & Process" && (r.dataType === "Traces" || r.dataType === "Metrics")));
  const countOf = (dataType: string) =>
    rows.find((r) => r.costType === "Ingest & Process" && r.dataType === dataType)?.count ?? 0;
  const traceCount = countOf("Traces");
  const metricCount = countOf("Metrics");
  if (traceCount > 0 || traceMetric.traces.billableGiB > 0 || traceMetric.traces.includedGiB > 0) {
    out.push({
      dataType: "Traces",
      costType: "Ingest & Process",
      totalBilledGiB: traceMetric.traces.billableGiB,
      estimatedCostUsd: traceMetric.traces.billableGiB * rates.ingest.traces,
      count: traceCount,
      unit: "GiB",
      billableQuantity: traceMetric.traces.billableGiB,
      includedQuantity: traceMetric.traces.includedGiB,
    });
  }
  if (metricCount > 0 || traceMetric.metrics.billableDataPoints > 0 || traceMetric.metrics.includedDataPoints > 0) {
    out.push({
      dataType: "Metrics",
      costType: "Ingest & Process",
      totalBilledGiB: 0,
      estimatedCostUsd: traceMetric.metrics.billableDataPoints * rates.ingest.metrics,
      count: metricCount,
      unit: "data points",
      billableQuantity: traceMetric.metrics.billableDataPoints,
      includedQuantity: traceMetric.metrics.includedDataPoints,
    });
  }
  return out.sort((a, b) => a.dataType.localeCompare(b.dataType) || a.costType.localeCompare(b.costType));
}

export default async function (
  payload: unknown = undefined
): Promise<IngestQueryByDataTypeRow[] | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const range = resolveTimeRange(payload);
  // R3 speed check: the Traces/Metrics queries need neither the rate card nor the settings, so
  // they start at once; the by-type query needs the rates and starts as soon as they load.
  const [traceMetricRecords, { rates, appSettings, records }] = await Promise.all([
    fetchTraceMetricRecords(range),
    (async () => {
      const [rateCard, settings] = await Promise.all([resolveRateCard(), resolveAppSettings()]);
      const typeRates = typeRatesOf(rateCard);
      const query = buildQuery(typeRates);
      // Billing events are independent deltas (see above), so a window Grail cannot finish in one query is cut in
      // two and the halves' sums are added: exact, and no failure at the ~20 s ceiling.
      const slices = await runAdaptive(range, (slice) => runDqlWithRetry(query, slice, { ceilingRetry: false }), { minMs: MIN_SLICE_MS });
      return { rates: typeRates, appSettings: settings, records: sumByDataType(slices.flatMap((slice) => slice.records)) };
    })(),
  ]);
  const traceMetric = aggregateTraceMetricIngest(traceMetricRecords.slots, traceMetricRecords.dayBuckets, {
    extendedTraceIngest: appSettings.settings.extendedTraceIngest === true,
  });
  const rows: IngestQueryByDataTypeRow[] = records.map((record) => {
    const totalBilledGiB = toNumber(record?.["totalBilledGiB"]);
    return {
      dataType: toStr(record?.["dataType"]),
      costType: toStr(record?.["costType"]),
      totalBilledGiB,
      estimatedCostUsd: toNumber(record?.["estimatedCostUsd"]),
      count: toNumber(record?.["count"]),
      unit: "GiB",
      billableQuantity: totalBilledGiB,
      includedQuantity: 0,
    };
  });
  return applyTraceMetricIngest(rows, traceMetric, rates);
}
