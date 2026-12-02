import assert from "node:assert/strict";
import test from "node:test";
import { bucketSaving, capAssetSavings, duplicateSaving, metricSaving, patternSaving, refreshSaving } from "../api/lib/findingSavings";
import { allocateQuerySavings } from "../ui/app/lib/querySavings";

test("scenarios price avoidable billed volume and retain one duplicate copy", () => {
  assert.equal(bucketSaving(16, 2, 8).usd, 4);
  assert.equal(bucketSaving(16, 90, 8).usd, 16);
  assert.equal(refreshSaving(100, 100, 75, 1, 2).usd, 63);
  assert.equal(refreshSaving(100, 100, 8, 1, 2).usd, 0);
  assert.equal(duplicateSaving(4, "B", ["A", "B"]).usd, 4);
  assert.equal(duplicateSaving(7, "A", ["A", "B"]).usd, 0);
  assert.equal(duplicateSaving(7, "A", []).usd, 0);
  assert.equal(metricSaving("synthetic | summarize count()", 14, 30, 0.1).usd, 11);
  assert.equal(metricSaving("synthetic | summarize count(), by: group", 14, 30, 0.1).usd, 0);
});

test("overlapping interventions and repeated groups are never added twice", () => {
  const entry = { findingType: "Bucket", queryText: "shape", groupKey: "group-A", saving: { usd: 5, explanation: "bucket share" } };
  const other = { ...entry, groupKey: "group-B", saving: { usd: 7, explanation: "bucket share" } };
  const duplicate = { findingType: "Duplicate", queryText: "shape", saving: { usd: 10, explanation: "copy" } };
  assert.equal(patternSaving([entry, entry, other, duplicate]).usd, 12);
  assert.equal(patternSaving([]).usd, 0);
  const visiblePatterns = [{ saving: { usd: 10, explanation: "sample" } }];
  assert.equal(capAssetSavings(20, 8, visiblePatterns), 8);
  assert.equal(visiblePatterns[0].saving.usd, 4);
  assert.equal(capAssetSavings(8, 0, visiblePatterns), 0);
  assert.equal(visiblePatterns[0].saving.usd, 0);
});

test("query allocations stay bounded across rows, partial coverage and truncated previews", () => {
  const row = { id: "one", assetId: "test-doc", assetType: "Dashboard" as const, appContext: "", queryText: "shape", queryTextTruncated: false, billedCost: 25 };
  const asset = { hasActualCost: true, queryEvidencePatterns: [{ patternText: "shape", combinedCostUsd: 100, saving: { usd: 40, explanation: "sample" } }] };
  const assets = new Map([[row.assetId, asset]]);
  const result = allocateQuerySavings([row, { ...row, id: "two", billedCost: 75 }, { ...row, id: "preview", queryTextTruncated: true }], assets);
  assert.equal(result.get("one")?.usd, 10);
  assert.equal(result.get("two")?.usd, 30);
  assert.equal(result.has("preview"), false);
  assert.equal(allocateQuerySavings([row], assets).get("one")?.usd, 10);
  assert.equal(allocateQuerySavings([{ ...row, billedCost: 200 }], assets).get("one")?.usd, 40);
});
