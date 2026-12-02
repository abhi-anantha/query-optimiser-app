import test from "node:test";
import assert from "node:assert/strict";
import { kpiUnitCosts } from "../ui/app/lib/overviewModel";
import type { IngestQueryByDataTypeRow, RetainByDataTypeRow } from "../ui/app/types/overview";

const iq = (dataType: string, costType: string, totalBilledGiB: number, estimatedCostUsd: number): IngestQueryByDataTypeRow =>
  ({ dataType, costType, totalBilledGiB, estimatedCostUsd, count: 1 });
const ret = (dataType: string, totalBilledGiB: number, estimatedCostUsd: number): RetainByDataTypeRow =>
  ({ dataType, totalBilledGiB, estimatedCostUsd, dayCount: 10 });
const near = (actual: number | null, expected: number) => {
  assert.ok(actual !== null, `expected ${expected}, got null`);
  assert.ok(Math.abs(actual - expected) < 1e-9, `expected ${expected}, got ${actual}`);
};

test("Query, Ingest & Process and Retain are each cost per GiB over their own rows", () => {
  const costs = kpiUnitCosts(
    [iq("Logs", "Query", 100, 5), iq("Logs", "Ingest & Process", 200, 40)],
    [ret("Logs", 1000, 7)]
  );
  near(costs.query, 0.05);
  near(costs.ingest, 0.2);
  near(costs.retain, 0.007);
});

test("a Metrics ingest row with no GiB is left out of both the cost and the volume", () => {
  const costs = kpiUnitCosts(
    [iq("Logs", "Ingest & Process", 100, 20), iq("Metrics", "Ingest & Process", 0, 50)],
    []
  );
  // 20 / 100, not (20 + 50) / 100.
  near(costs.ingest, 0.2);
});

test("no rows for a cost type => null", () => {
  assert.deepEqual(kpiUnitCosts([], []), { query: null, ingest: null, retain: null });
  const onlyIngest = kpiUnitCosts([iq("Logs", "Ingest & Process", 100, 20)], []);
  assert.equal(onlyIngest.query, null);
  assert.equal(onlyIngest.retain, null);
  near(onlyIngest.ingest, 0.2);
});

test("rows with zero GiB only => null", () => {
  const costs = kpiUnitCosts(
    [iq("Metrics", "Ingest & Process", 0, 50), iq("Logs", "Query", 0, 3)],
    [ret("Logs", 0, 4)]
  );
  assert.deepEqual(costs, { query: null, ingest: null, retain: null });
});

test("several data types in one cost type are summed (weighted), not averaged", () => {
  const costs = kpiUnitCosts(
    [iq("Logs", "Ingest & Process", 100, 10), iq("Traces", "Ingest & Process", 300, 60)],
    [ret("Logs", 1000, 10), ret("Traces", 3000, 60)]
  );
  // (10 + 60) / (100 + 300) = 0.175; the average of 0.1 and 0.2 would be 0.15.
  near(costs.ingest, 0.175);
  near(costs.retain, 0.0175);
});
