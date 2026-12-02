import { resolveTimeRange, runDqlWithRetry, toStr, timeframeInputFailure } from "./lib/dql";

// QEE exposes per-bucket scan volume, distinct from BUE billed bytes. The numeric
// scanned_bytes field and bucket/table dimensions were verified against this tenant.
// No BUE join, query-text inference, or cost conversion is involved.
const QUERY = `fetch dt.system.query_executions
| fieldsAdd scanBytes = toDouble(scanned_bytes)
| summarize scannedBytes = sum(scanBytes), records = count(),
    missingMeasurements = countIf(isNull(scanBytes) or scanBytes < 0), by:{bucket, table}`;

function nonnegative(value: unknown): number | null {
  if (value == null || value === "") return null;
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(number) && number >= 0 ? number : null;
}

export default async function (payload: unknown = undefined) {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  const period = resolveTimeRange(payload);
  const result = await runDqlWithRetry(QUERY, period, { maxResultRecords: 10000 });
  // Never silently present a result-cap slice as a complete bucket inventory.
  if (result.records.length >= 10000) throw new Error("Bucket scan results reached the response limit. Narrow the timeframe.");
  return {
    period,
    rows: result.records.map((record) => {
      const bytes = nonnegative(record["scannedBytes"]);
      const missing = nonnegative(record["missingMeasurements"]);
      return {
        bucketName: toStr(record["bucket"]), table: toStr(record["table"]),
        queryScannedGiB: bytes !== null && missing === 0 ? bytes / 1073741824 : null,
        records: nonnegative(record["records"]),
      };
    }),
  };
}
