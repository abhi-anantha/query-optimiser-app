import test from "node:test";
import assert from "node:assert/strict";
import {
  BAND_GAP_T,
  BAND_T,
  bandTById,
  bandXT,
  bandXTById,
  costAxisT,
  exposureLog,
  isBandAsset,
  remapBelowBand,
  resolveCollisions,
  twoPartT,
  type CollisionItem,
  type CostAxisRow,
} from "../ui/app/lib/quadrantLayout";
import type { QuadrantLabel } from "../ui/app/types/assetWorkspace";

// Cost divider at $100 (log space), scale ends at $1 and $10,000.
const MEAN = exposureLog(100);
const MIN = exposureLog(1);
const MAX = exposureLog(10_000);

const row = (id: string, quadrant: QuadrantLabel, cost: number, findings = 0): CostAxisRow => ({
  id,
  quadrant,
  recommendationCount: findings,
  actualAssetCostUsd: cost,
});
const tOf = (r: CostAxisRow, rows: CostAxisRow[]) => costAxisT(r, MIN, MEAN, MAX, bandTById(rows, MEAN));

test("band membership: Deprioritise, no findings, cost above the divider", () => {
  assert.equal(isBandAsset(row("a", "deprioritise", 500), MEAN), true);
  assert.equal(isBandAsset(row("b", "deprioritise", 500, 2), MEAN), false);
  assert.equal(isBandAsset(row("c", "deprioritise", 100), MEAN), false);
  assert.equal(isBandAsset(row("d", "deprioritise", 50), MEAN), false);
  assert.equal(isBandAsset(row("e", "quick_win", 500), MEAN), false);
  assert.equal(isBandAsset(row("f", "act_now", 500), MEAN), false);
});

test("band: higher cost sits closer to the divider, evenly spaced by rank, cheapest at BAND_T", () => {
  const rows = [row("a", "deprioritise", 200), row("b", "deprioritise", 5000), row("c", "deprioritise", 900)];
  const band = bandTById(rows, MEAN);
  assert.equal(band.get("b"), 0);
  assert.equal(band.get("c"), BAND_T / 2);
  assert.equal(band.get("a"), BAND_T);
});

test("band: equal costs share t; a single band asset sits on the divider", () => {
  const rows = [row("a", "deprioritise", 300), row("b", "deprioritise", 300), row("c", "deprioritise", 900)];
  const band = bandTById(rows, MEAN);
  assert.equal(band.get("a"), band.get("b"));
  assert.equal(band.get("a"), BAND_T);
  assert.equal(band.get("c"), 0);
  assert.deepEqual([...bandTById([row("z", "deprioritise", 400)], MEAN)], [["z", 0]]);
  // Several assets all at one cost: everyone on the divider.
  const same = bandTById([row("x", "deprioritise", 400), row("y", "deprioritise", 400)], MEAN);
  assert.deepEqual([...same.values()], [0, 0]);
});

test("band reserves the top 45% of the Deprioritise half, then a 4% gap", () => {
  assert.equal(BAND_T, 0.45);
  assert.equal(BAND_GAP_T, 0.04);
  const rows = [row("a", "deprioritise", 200), row("b", "deprioritise", 5000)];
  assert.equal(tOf(rows[0], rows), 0.45);
  assert.equal(remapBelowBand(0, true), 0.49);
});

test("band x: within [0.05, 0.6], by cost rank only, neighbours not aligned", () => {
  const costs = [5000, 3000, 2000, 900, 700, 500, 400, 300, 200, 150, 120, 101];
  const rows = costs.map((cost, i) => row(`r${i}`, "deprioritise", cost));
  const xs = bandXTById(rows, MEAN);
  assert.equal(xs.size, costs.length);
  for (const [id, x] of xs) assert.ok(x >= 0.05 && x <= 0.6, `${id} x ${x} out of range`);
  // Rank i (most expensive = 0) gets bandXT(i), whatever the input order or ids.
  costs.forEach((_, i) => assert.equal(xs.get(`r${i}`), bandXT(i)));
  assert.deepEqual([...bandXTById([...rows].reverse(), MEAN)].sort(), [...xs].sort());
  const renamed = bandXTById(rows.map((r) => ({ ...r, id: `z${r.id}` })), MEAN);
  assert.deepEqual([...renamed.values()].sort(), [...xs.values()].sort());
  assert.equal(bandXT(0), 0.05);
  for (let i = 1; i < costs.length; i++) assert.ok(Math.abs(bandXT(i) - bandXT(i - 1)) > 0.1, `rank ${i} aligned`);
  // Non-band rows get no band x.
  assert.equal(bandXTById([row("n", "deprioritise", 50), row("f", "deprioritise", 500, 2)], MEAN).size, 0);
});

test("band: order does not depend on input order", () => {
  const rows = [row("a", "deprioritise", 200), row("b", "deprioritise", 5000), row("c", "deprioritise", 900)];
  assert.deepEqual([...bandTById(rows, MEAN)].sort(), [...bandTById([...rows].reverse(), MEAN)].sort());
});

test("non-band Deprioritise stays below the band and keeps true-cost order", () => {
  const others = [1, 2, 10, 40, 99, 100].map((cost, i) => row(`o${i}`, "deprioritise", cost, i % 2));
  const rows = [row("band", "deprioritise", 400), ...others];
  const ts = others.map((r) => tOf(r, rows));
  for (const t of ts) assert.ok(t >= BAND_T + BAND_GAP_T && t <= 1, `t ${t} inside the band`);
  // Higher cost → closer to the divider (smaller t); strictly ordered for distinct costs.
  for (let i = 1; i < ts.length; i++) assert.ok(ts[i] < ts[i - 1], `t not ordered at ${i}`);
  assert.equal(tOf(others[0], rows), 1);
  assert.equal(tOf(others[others.length - 1], rows), BAND_T + BAND_GAP_T);
  assert.equal(remapBelowBand(0, true), BAND_T + BAND_GAP_T);
  assert.equal(remapBelowBand(1, true), 1);
});

test("no band assets: the mapping is the plain two-part scale", () => {
  const rows = [
    row("a", "deprioritise", 50, 1),
    row("b", "deprioritise", 3),
    row("c", "deprioritise", 500, 1),
    row("d", "quick_win", 20),
    row("e", "act_now", 2000, 3),
    row("f", "plan_and_fund", 300),
  ];
  assert.equal(bandTById(rows, MEAN).size, 0);
  const highCost: Record<QuadrantLabel, boolean> = {
    act_now: true,
    plan_and_fund: true,
    quick_win: false,
    deprioritise: false,
  };
  for (const r of rows) {
    const plain = twoPartT(exposureLog(r.actualAssetCostUsd), MIN, MEAN, MAX, highCost[r.quadrant]);
    assert.equal(tOf(r, rows), plain, r.id);
  }
  assert.equal(remapBelowBand(0.3, false), 0.3);
});

test("band present: other quadrants keep the plain two-part scale", () => {
  const rows = [row("band", "deprioritise", 400), row("q", "quick_win", 20), row("e", "act_now", 2000, 3)];
  assert.equal(tOf(rows[1], rows), twoPartT(exposureLog(20), MIN, MEAN, MAX, false));
  assert.equal(tOf(rows[2], rows), twoPartT(exposureLog(2000), MIN, MEAN, MAX, true));
});

const BOUNDS = { minX: 0, maxX: 400, minY: 0, maxY: 200 };
const item = (id: string, x: number, y: number, r = 6, bounds = BOUNDS): CollisionItem => ({ id, x, y, r, bounds });

function assertNoOverlap(items: CollisionItem[], positions: Map<string, { x: number; y: number }>) {
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = positions.get(items[i].id)!;
      const b = positions.get(items[j].id)!;
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= items[i].r + items[j].r, `${items[i].id}/${items[j].id} overlap`);
    }
  }
}

test("x-only collision: y unchanged, overlaps resolved, bounds respected", () => {
  // A crowd stacked on one point plus a few near neighbours at slightly different y.
  const items = [
    ...Array.from({ length: 12 }, (_, k) => item(`s${String(k).padStart(2, "0")}`, 200, 100)),
    item("n1", 205, 103),
    item("n2", 195, 97, 9),
    item("edge", 2, 50),
    item("edge2", 3, 52),
  ];
  const result = resolveCollisions(items, { gap: 1, axis: "x" });
  for (const it of items) {
    const p = result.positions.get(it.id)!;
    assert.equal(p.y, it.y, `${it.id} y moved`);
    assert.ok(p.x >= it.bounds.minX && p.x <= it.bounds.maxX, `${it.id} out of bounds`);
  }
  assert.equal(result.overlapCount, 0);
  assertNoOverlap(items, result.positions);
});

test("x-only collision: equal x splits by id (lower id goes left)", () => {
  const result = resolveCollisions([item("b", 100, 50), item("a", 100, 50)], { axis: "x" });
  assert.ok(result.positions.get("a")!.x < result.positions.get("b")!.x);
  assert.equal(result.positions.get("a")!.y, 50);
  assert.equal(result.positions.get("b")!.y, 50);
});

test("x-only collision: deterministic for the same input in any order", () => {
  const items = Array.from({ length: 20 }, (_, k) => item(`m${k}`, 150 + (k % 3), 80 + (k % 2) * 4));
  const one = resolveCollisions(items, { axis: "x" });
  const two = resolveCollisions([...items].reverse(), { axis: "x" });
  assert.deepEqual([...one.positions].sort(), [...two.positions].sort());
  assert.equal(one.overlapCount, two.overlapCount);
});

test("x-only collision: a crowd that cannot fit stays in bounds and its overlap is counted", () => {
  const tight = { minX: 0, maxX: 20, minY: 0, maxY: 20 };
  const items = Array.from({ length: 6 }, (_, k) => item(`c${k}`, 10, 10, 6, tight));
  const result = resolveCollisions(items, { axis: "x" });
  for (const it of items) {
    const p = result.positions.get(it.id)!;
    assert.equal(p.y, 10);
    assert.ok(p.x >= 0 && p.x <= 20);
  }
  assert.ok(result.overlapCount > 0);
});
