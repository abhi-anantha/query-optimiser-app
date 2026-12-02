import test from "node:test";
import assert from "node:assert/strict";
import { dailySpikes } from "../ui/app/lib/spendMonitoring";
import type { TrendByBucketRow } from "../ui/app/types/overview";

const row = (day: number, bucketName: string, estimatedCostUsd: number): TrendByBucketRow => ({
  day: new Date(Date.UTC(2024, 1, day)).toISOString(), bucketName, estimatedCostUsd, dataType: "Logs",
  costType: "Retain", quantity: 1, unit: "GiB-day", includedQuantity: 0, isRWIQ: false,
});

test("spikes exclude partial days, name the largest incremental driver and require recent history", () => {
  const rows = [1, 2, 3, 4, 5, 6, 16].flatMap(day => [row(day,"steady", 10), row(day, "variable", day >= 5 ? 30 : 1)]);
  const series = dailySpikes(rows, "2024-02-01T12:00:00Z", "2024-02-16T20:00:00Z");
  assert.deepEqual(series[3].spike, {baseline: 11, driver: "variable"});
  assert.deepEqual(series.map(point => point.day.slice(-2)), ["02", "03", "04", "05", "06"]);
  assert.equal(dailySpikes(rows, "2024-02-01", "2024-02-17").at(-1)?.spike, null);
  assert.equal(dailySpikes(rows, "2024-02-04", "2024-02-06").at(-1)?.spike, null);
});
