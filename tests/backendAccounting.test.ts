import test from "node:test";
import assert from "node:assert/strict";
import { summariseContextCostRecords } from "../api/lib/contextCostCensus";
import { planBilledPieces } from "../api/lib/billedPieces";
import { classifyAssetType, isMisKeyedContextFinding } from "../api/lib/assetClassification";
import { assignQuadrant, centredMeanAxis, exposureLog } from "../api/lib/quadrant";
import { selectCurrentQuote, parsePrice } from "../api/lib/rateCardModel";
import { redactDqlForAssist } from "../api/lib/assistRedaction";

test("billing pieces preserve exact endpoints and have contiguous half-hour boundaries", () => {
  const range = { from: "2026-11-01T10:12:00.000Z", to: "2026-11-26T11:11:00.000Z" };
  const pieces = planBilledPieces(range);
  assert.equal(pieces.length, 4);
  assert.equal(pieces[0].from, range.from);
  assert.equal(pieces[3].to, range.to);
  for (let i = 1; i < pieces.length; i++) {
    assert.equal(pieces[i - 1].to, pieces[i].from);
    assert.equal(Date.parse(pieces[i].from) % 1_800_000, 0);
  }
});

test("document and integration attribution distinguish dashboards, notebooks, workflows and detectors", () => {
  assert.equal(classifyAssetType("test", "notebook", ""), "Notebook");
  assert.equal(classifyAssetType("", "", "dynatrace.automations"), "Workflow");
  assert.equal(classifyAssetType("", "", "dt.davis.anomaly-detector"), "Davis Anomaly Detector");
  assert.equal(classifyAssetType("", "", ""), "Query API / Integration");
  assert.equal(isMisKeyedContextFinding("route", "apps", "dynatrace.logs"), true);
  assert.equal(isMisKeyedContextFinding("route", "apps", "dynatrace.dashboards"), false);
});

test("the latest applicable quote covers its final UTC day and free rates stay zero", () => {
  const quotes = [
    { startTime: "2026-01-01", endTime: "2026-12-31" },
    { startTime: "2026-11-01", endTime: "2026-11-30" },
  ];
  assert.equal(selectCurrentQuote(quotes, Date.parse("2026-11-30T23:59:59Z"))?.quote, quotes[1]);
  assert.equal(selectCurrentQuote(quotes, Date.parse("2027-01-01")), null);
  assert.equal(parsePrice("0"), 0);
  assert.equal(parsePrice(-1), null);
});

test("quadrants preserve the mean tie rule and zero-cost floor", () => {
  assert.equal(centredMeanAxis([4, 4]).status, "degenerate_zero_variance");
  assert.equal(assignQuadrant(4, 2, exposureLog(4), 2), "deprioritise");
  assert.equal(assignQuadrant(8, 1, exposureLog(4), 2), "act_now");
  assert.equal(exposureLog(0), exposureLog(0.25));
});

test("Assist strips literals and comments before sending query structure", () => {
  const text = redactDqlForAssist('fetch logs | filter field == "sample" // sample note');
  assert.ok(text.includes("<redacted-literal-1>"));
  assert.ok(!text.includes("sample"));
});

test("billing attribution reconciles document and context costs including free and legacy rows", () => {
  const census = summariseContextCostRecords([
    {attribution: "Dashboard", totalBilledBytes: 1073741824, totalBilledCostUsd: 0},
    {attribution: "Notebook", totalBilledBytes: 2147483648},
    {attribution: "Workflow", resolvedAppContext: "workflow-test", totalBilledCostUsd: 2, billedEventCount: 2},
    {attribution: "Workflow", resolvedAppContext: "dt.workflow", totalBilledCostUsd: 3, billedEventCount: 1},
  ], 1.5);
  assert.deepEqual(census.documentBilledCostUsd, {Notebook: 3, Dashboard: 0});
  assert.equal(census.byClassKey.get("dynatrace.automations")?.billedCostUsd, 5);
  assert.equal(census.totalBilledCostUsd, 8);
  assert.equal(census.cells.reduce((sum, cell) => sum + cell.billedCostUsd, 0), census.totalBilledCostUsd);
});
