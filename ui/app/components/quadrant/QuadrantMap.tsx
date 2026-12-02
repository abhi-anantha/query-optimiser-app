import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Text } from "@dynatrace/strato-components/typography";
import { Button } from "@dynatrace/strato-components/buttons";
import Colors from "@dynatrace/strato-design-tokens/colors";
import BoxShadows from "@dynatrace/strato-design-tokens/box-shadows";
import { formatUsd } from "../../lib/format";
import { InfoTooltip } from "../InfoTooltip";
import type { AssetWorkspaceRowWithId } from "../assetWorkspace/AssetWorkspaceTable";
import { clubbedAssetLabel } from "../../lib/assetLabels";
import { assetDisplayLabel, type DocumentLabels } from "../../lib/privateAssetLabel";
import {
  bandTById,
  bandXTById,
  costAxisT,
  exposureLog,
  quadrantHalves,
  resolveCollisions,
  twoPartT,
  type CollisionItem,
} from "../../lib/quadrantLayout";
import type { AssetByTypeCounts, AxisMetadata, QuadrantLabel } from "../../types/assetWorkspace";
import { TYPE } from "../../lib/typography";

// Quadrant Build Plan Q13c — the built-in chart (Strato's XYChart) is removed
// entirely, per the user's explicit decision. A self-contained plot replaces it.
//
// Q13d, Step 1 — the plot box is no longer a fixed-aspect-ratio square (it is now
// sized from the viewport, so the whole map fits on one screen — see
// `PLOT_HEIGHT_CSS` below). Q13c's original plot used an SVG with
// `preserveAspectRatio="none"` stretched over that square box; stretching the SAME
// SVG non-uniformly over a NON-square box would scale x and y by different factors,
// turning every circular mark into an ellipse. Marks (and the two dividers) are
// therefore now plain HTML elements, each positioned with independent left/top
// (from the two-part scale; now inset from the dividers, see `axisOffsetCss`) and sized in
// real, fixed CSS px — so a mark is a true circle regardless of the box's own
// width-to-height ratio.
//
// Q18 — the per-mark Strato Tooltip anchors are replaced by one hover card and one
// click (selected-mark) card, both plain HTML inside the plot box and placed from the
// marks' own laid-out offsets (see `placeCard`). Quadrant names moved out of the plot
// corners into a label row above and below the plot box.

export const QUADRANT_COLORS: Record<QuadrantLabel, string> = {
  act_now: Colors.Background.Container.Success.Accent,
  plan_and_fund: Colors.Background.Container.Primary.Accent,
  quick_win: Colors.Background.Container.Warning.Accent,
  deprioritise: Colors.Background.Container.Neutral.Accent,
};

export const QUADRANT_LABEL: Record<QuadrantLabel, string> = {
  act_now: "Act Now",
  plan_and_fund: "Plan & Fund",
  quick_win: "Quick Win",
  deprioritise: "Deprioritise",
};

export const QUADRANT_INFO: Record<QuadrantLabel, string> = {
  plan_and_fund:
    "Cost above the dividing line and more queries to change than average. Higher bubbles cost more; further left means more queries to change. Bubble size is the number of findings. Bubbles only move sideways to avoid overlapping, so height always follows cost.",
  act_now:
    "Cost above the dividing line and fewer queries to change than average. Start here. Higher bubbles cost more; further right means fewer queries to change. Bubble size is the number of findings. Bubbles only move sideways to avoid overlapping, so height always follows cost.",
  quick_win:
    "Cost below the dividing line and fewer queries to change than average. Lower bubbles cost less; further right means fewer queries to change. Bubble size is the number of findings. Bubbles only move sideways to avoid overlapping, so height always follows cost.",
  deprioritise:
    "Cost below the dividing line and more queries to change than average, plus assets with billed cost but no findings. No-finding assets that cost more than the dividing line sit at the top of this corner, sorted by cost with the highest at the top; their height is not drawn to scale. Below them, lower bubbles cost less. Bubbles only move sideways to avoid overlapping.",
};

// D11 (Q13b)/Step 4 (Q13c) — a short, readable label, made consistent across asset
// types: document-backed assets get "<Type> · <first 8 id chars>"; real integration
// identities get "Integration · <real name>" (previously bare, e.g. "dtctl CLI" with
// no type prefix — inconsistent with the document-backed format). Dashboard/notebook
// NAME resolution stays permanently out of scope — this is not that.
// Q20-B (D1): the clubbed Davis / Workflows assets and the unattributed Query API
// remainder get their own short names ("Davis anomaly detectors", "Workflows",
// "Query API (unattributed)").
export function shortLabel(row: Pick<AssetWorkspaceRowWithId, "documentId" | "assetType" | "sourceContext">): string {
  if (row.documentId) {
    return `${row.assetType} · ${row.documentId.slice(0, 8)}`;
  }
  return clubbedAssetLabel(row.sourceContext) ?? `Integration · ${row.sourceContext || row.assetType}`;
}

/** Q18 — finding-type keys and their display names, in tie-break order (the first
 * listed wins a tie for "Top finding"). Exported so the detail panel can reuse them. */
export type FindingTypeKey = keyof AssetByTypeCounts;

export const FINDING_TYPE_LABEL: Record<FindingTypeKey, string> = {
  trueDuplicate: "Duplicate Query Detection",
  highRefresh: "High-Refresh Dashboard",
  missingBestPractices: "Missing Best Practices",
  logToMetric: "DQL-to-Metric Candidate",
  zombieQuery: "High-volume Query Owner",
};

const FINDING_TYPE_ORDER = Object.keys(FINDING_TYPE_LABEL) as FindingTypeKey[];

/** The finding type with the highest count (ties: first in `FINDING_TYPE_ORDER`), plus
 * the total across all types; `null` when there are no findings at all. */
function topFinding(byType: AssetByTypeCounts): { type: FindingTypeKey; count: number; total: number } | null {
  let best: FindingTypeKey = FINDING_TYPE_ORDER[0];
  let total = 0;
  for (const type of FINDING_TYPE_ORDER) {
    total += byType[type];
    if (byType[type] > byType[best]) best = type;
  }
  return total > 0 ? { type: best, count: byType[best], total } : null;
}

/** "2.5" / "3" — one decimal, a trailing ".0" dropped. */
function formatOneDecimal(value: number): string {
  return String(Math.round(value * 10) / 10);
}

interface MarkDatum {
  id: string;
  label: string;
  costUsd: number;
  costLog: number;
  effort: number;
  quadrant: QuadrantLabel;
  truncated: boolean;
  findings: number;
  /** Q18 — the source row, for the click card's byType/assetType/documentId. */
  row: AssetWorkspaceRowWithId;
}

export interface QuadrantMapProps {
  /** The rows to actually RENDER as marks — the shortlist of 25 or, with "Show
   * all", the full eligible population. */
  rows: AssetWorkspaceRowWithId[];
  /** Step 3.5 — the FULL eligible population, always, regardless of what `rows`
   * contains. Used to compute the real min/max of effort/cost for the two-part
   * scale — real bug found and fixed here: using `rows` for this would make the
   * axis scale itself shift when the shortlist/"Show all" toggle changes the
   * rendered subset's own real min/max, silently moving every mark despite the
   * requirement that "Show all" changes how many marks appear but moves none of
   * them. Also the source of the same-effort spread groups, for the same reason. */
  fullEligibleRows: AssetWorkspaceRowWithId[];
  exposureAxis: AxisMetadata;
  effortAxis: AxisMetadata;
  cohortLabel: string;
  onSelectRow: (row: AssetWorkspaceRowWithId) => void;
  /** Id of the currently selected row; its mark is ringed and drawn on top. */
  selectedId?: string | null;
  /** Fill the parent's height; the plot box flexes (min `PLOT_MIN_HEIGHT_PX`) instead of `PLOT_HEIGHT_CSS`. */
  fillHeight?: boolean;
  /** Q18 — the click card's "Top finding" link; absent = the footer is plain text. */
  onOpenFindingType?: (rowId: string, findingType: FindingTypeKey) => void;
  /** R7 (R6 fix) — the new view's Prioritise tab: the details panel is open whenever an
   * asset is selected, so the click card (same content) is not shown beside it. The
   * mark stays ringed; hover card and Escape are unchanged. Classic leaves this off. */
  hideClickCard?: boolean;
  /** Prioritise uses "large": it widens the bubble range (10-36px instead of 8-24px), same
   * area-proportional formula; the axis inset grows with the max radius. Presentation only. */
  bubbleScale?: BubbleScale;
  /** Document labels (new view only): a private Dashboard / Notebook reads "Private Dashboard
   * 80e5cbcb…", an accessible one with a name "<name> Dashboard" in the cards. Absent
   * (classic): labels unchanged. Display only; marks, ids and layout are unaffected. */
  documentLabels?: DocumentLabels;
}

// Fixed px inset on BOTH sides of every half (plot edge and divider), one value for
// all marks: max radius + selected growth 2 + selected ring 5 + 1px border + 1px
// divider + 3px gap. Default scale: 12 + 12 = 24px; smallest half (260px / 2 = 130px)
// keeps 130 - 2*24 = 82px. The inset is derived from the active scale's
// max radius (`axisInsetPx`) — "large" (max radius 18) gives 30px, keeping 70px.
// Q14 — the collision pass keeps every centre inside this same inset box of its own
// half (`halfRange`), so the divider clearance never drops below what the scale gives.
const INSET_BEYOND_MAX_RADIUS_PX = 2 + 5 + 1 + 1 + 3;
// Q14 — minimum edge-to-edge gap the collision pass leaves between two marks. Edge to
// edge (radii are added by the pass), so it holds at any bubble scale.
const COLLISION_GAP_PX = 1;
// Step 3 — shared-value spread band, in t-space (fraction of one half's usable
// travel; ~ the old 4%-of-plot band over a 44%-of-plot half). Ordered by asset id,
// never by cost or any value already on an axis.
const SPREAD_BAND_T = 0.09;

// Bubble diameter by finding count (area-proportional).
// Two ranges: "default" is the original 8-24px (classic Quadrant); "large" is Prioritise's.
export type BubbleScale = "default" | "large";
// `uniform` = every bubble has the same finding count.
const DIAMETER_RANGE_PX: Record<BubbleScale, { min: number; max: number; uniform: number }> = {
  default: { min: 8, max: 24, uniform: 12 },
  large: { min: 10, max: 36, uniform: 16 },
};

function bubbleDiameter(findings: number, min: number, max: number, scale: BubbleScale): number {
  const range = DIAMETER_RANGE_PX[scale];
  if (!(max > min)) return range.uniform;
  if (findings <= 0) return range.min;
  const t = Math.min(Math.max((findings - min) / (max - min), 0), 1);
  const minArea = range.min * range.min;
  const maxArea = range.max * range.max;
  return Math.sqrt(minArea + t * (maxArea - minArea));
}

/** The axis inset for a scale (24px for "default", as before). */
function axisInsetPx(scale: BubbleScale): number {
  return DIAMETER_RANGE_PX[scale].max / 2 + INSET_BEYOND_MAX_RADIUS_PX;
}

function clamp01(v: number): number {
  return Math.min(Math.max(v, 0), 1);
}

/** Shared-value spread in t-space: the index-th of `count` marks sharing base `t`.
 * The group is shifted (not squashed) to fit inside [0,1], so it never crosses the divider. */
function spreadT(t: number, index: number, count: number): number {
  const step = SPREAD_BAND_T / count;
  const halfWidth = ((count - 1) / 2) * step;
  const centre = Math.min(Math.max(t, halfWidth), 1 - halfWidth);
  return clamp01(centre + (index - (count - 1) / 2) * step);
}

/** CSS left/top for a (half, t) position, with `inset` (`axisInsetPx`) clearance from both the
 * divider and the plot edge (no DOM measurement). `nearStart` = the half nearer left/top.
 * This intentionally changes the scale (previously "unchanged since Q13c") for divider clearance. */
function axisOffsetCss(nearStart: boolean, t: number, inset: number): string {
  const sign = nearStart ? "-" : "+";
  return `calc(50% ${sign} ${inset}px ${sign} ${t.toFixed(4)} * (50% - ${2 * inset}px))`;
}

/** Q14 — `axisOffsetCss` in px for a measured axis length (same formula). */
function axisOffsetPx(nearStart: boolean, t: number, length: number, inset: number): number {
  const travel = length / 2 - 2 * inset;
  return nearStart ? length / 2 - inset - t * travel : length / 2 + inset + t * travel;
}

/** Q14 — the px range a centre may occupy in one half: `axisOffsetPx` at t = 0..1. */
function halfRange(nearStart: boolean, length: number, inset: number): { min: number; max: number } {
  const a = axisOffsetPx(nearStart, 0, length, inset);
  const b = axisOffsetPx(nearStart, 1, length, inset);
  return { min: Math.min(a, b), max: Math.max(a, b) };
}

// Q13d, Step 1 — the plot's height comes from the viewport, not a fixed square
// aspect ratio, so the title, the summary cards, the coverage line, the whole plot
// and the cohort line all fit on one screen at 1440x900 without scrolling. The
// subtracted constant is the page's own fixed vertical budget above and below the
// plot: the Dynatrace app shell (header + tab bar), this page's own 16px top/bottom
// padding, the title/description block, the summary-card row, the coverage line (all
// above the plot), and the "Easier to fix" axis caption + cohort line + methodology
// caption this component renders below its own plot box — each with its layout gap.
// No browser tool is available this session to measure that budget from the real
// DOM (the same limitation noted in every prior phase's own evidence section), so
// this is a reasoned estimate, disclosed as such, not a live measurement. The clamp
// is what makes the exact constant non-critical: 320-520px is a wide enough band
// that a misestimate of a hundred-odd px either way still lands inside it on a
// normal laptop screen, and the min/max bounds are what actually guarantee the
// "fits on one screen" and "never so short marks overlap" outcomes, not the
// subtracted number itself.
// Q14 — floor lowered from 320px to `PLOT_MIN_HEIGHT_PX` (260px) so the whole plot,
// bottom quadrant names included, fits a 1280x720 window without scrolling.
const PLOT_HEIGHT_CSS = "clamp(260px, calc(100vh - 480px), 520px)";

// Q18 — the quadrant-name rows above and below the plot box: fixed height, outside
// the flexing plot, so `fillHeight` still flexes only the plot box itself.
const QUADRANT_NAME_ROW_PX = 20;
// Q14 — keep in step with `.quadrant-view` min-height in Quadrant.css (260 + 160).
const PLOT_MIN_HEIGHT_PX = 260;
const CLICK_CARD_WIDTH_PX = 268;
const HOVER_CARD_MAX_WIDTH_PX = 260;
const CARD_GAP_PX = 16;
const CARD_EDGE_PX = 8;

const QUADRANT_NAME_STYLE: React.CSSProperties = {
  ...TYPE.small,
  fontWeight: TYPE.emphasisWeight,
  color: Colors.Text.Neutral.Subdued,
};

// A quadrant name with its info icon immediately to its right, vertically centred.
// InfoTooltip's own 4px left margin provides the gap between name and icon.
function QuadrantName({ quadrant }: { quadrant: QuadrantLabel }) {
  const name = QUADRANT_LABEL[quadrant];
  return (
    <span style={{ display: "inline-flex", alignItems: "center" }}>
      <Text style={QUADRANT_NAME_STYLE}>{name}</Text>
      <InfoTooltip text={QUADRANT_INFO[quadrant]} ariaLabel={`About ${name}`} />
    </span>
  );
}

const CARD_STYLE: React.CSSProperties = {
  position: "absolute",
  boxSizing: "border-box",
  background: Colors.Background.Surface.Default,
  border: `1px solid ${Colors.Border.Neutral.Default}`,
  borderRadius: 6,
  boxShadow: BoxShadows.Surface.Floating.Rest,
};

interface CardPos {
  left: number;
  top: number;
}

/** Q18 — card placement from the mark's laid-out position. Marks are positioned with
 * CSS calc() strings and centred by a transform, and offsetLeft/offsetTop ignore
 * transforms, so they ARE the mark's centre in plot-box px. Right of the mark by
 * default; flipped to the left when that would overflow the right edge; vertically
 * centred on the mark, clamped `CARD_EDGE_PX` inside the plot box. */
function placeCard(mark: HTMLElement, card: HTMLElement, plotWidth: number, plotHeight: number): CardPos {
  const cx = mark.offsetLeft;
  const cy = mark.offsetTop;
  const radius = mark.offsetWidth / 2;
  const width = card.offsetWidth;
  const height = card.offsetHeight;
  let left = cx + radius + CARD_GAP_PX;
  if (left + width > plotWidth - CARD_EDGE_PX) left = Math.max(CARD_EDGE_PX, cx - radius - CARD_GAP_PX - width);
  const maxTop = Math.max(CARD_EDGE_PX, plotHeight - CARD_EDGE_PX - height);
  const top = Math.min(Math.max(cy - height / 2, CARD_EDGE_PX), maxTop);
  return { left, top };
}

function samePos(a: CardPos | null, b: CardPos | null): boolean {
  return a === b || (a !== null && b !== null && a.left === b.left && a.top === b.top);
}

export function QuadrantMap({
  rows,
  fullEligibleRows,
  exposureAxis,
  effortAxis,
  cohortLabel,
  onSelectRow,
  selectedId = null,
  fillHeight = false,
  onOpenFindingType,
  hideClickCard = false,
  bubbleScale = "default",
  documentLabels,
}: QuadrantMapProps) {
  // The cards' label: the Private or named label for a document, else the short label.
  const displayLabel = (m: MarkDatum) => assetDisplayLabel(m.row, m.label, documentLabels);
  // The inset follows the active scale's max radius.
  const axisInset = axisInsetPx(bubbleScale);
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  // Step 3 — real min/max of the ELIGIBLE population, computed here (never via
  // `Math.min(...array)`/`Math.max(...array)` — the exact spread-into-call-arguments
  // pattern Q11 found and fixed elsewhere; a manual reduce has no such ceiling).
  // `mean` itself is NOT recomputed — it is read directly from the response
  // (`exposureAxis.mean`/`effortAxis.mean`), per this phase's own explicit rule.
  const marks = useMemo<MarkDatum[]>(() => {
    return rows
      .filter((row): row is AssetWorkspaceRowWithId & { quadrant: QuadrantLabel } => row.quadrant !== null)
      .map((row) => ({
        id: row.id,
        label: shortLabel(row),
        costUsd: row.actualAssetCostUsd,
        costLog: exposureLog(row.actualAssetCostUsd),
        effort: row.effortPatternCount,
        quadrant: row.quadrant,
        truncated: row.queryEvidencePatternsTruncated,
        findings: row.recommendationCount,
        row,
      }));
  }, [rows]);

  // Step 3.5 — real min/max from the FULL eligible population (`fullEligibleRows`),
  // never from `marks` (which reflects only whatever subset `rows` currently
  // renders) — see this prop's own doc comment for the real bug this avoids.
  const { effortMin, effortMax, costMin, costMax, findingsMin, findingsMax } = useMemo(() => {
    let eMin = Infinity;
    let eMax = -Infinity;
    let cMin = Infinity;
    let cMax = -Infinity;
    let fMin = Infinity;
    let fMax = -Infinity;
    for (const row of fullEligibleRows) {
      if (row.quadrant === null) continue;
      const effort = row.effortPatternCount;
      const costLog = exposureLog(row.actualAssetCostUsd);
      if (effort < eMin) eMin = effort;
      if (effort > eMax) eMax = effort;
      if (costLog < cMin) cMin = costLog;
      if (costLog > cMax) cMax = costLog;
      const findings = Math.max(row.recommendationCount, 0);
      if (findings < fMin) fMin = findings;
      if (findings > fMax) fMax = findings;
    }
    return { effortMin: eMin, effortMax: eMax, costMin: cMin, costMax: cMax, findingsMin: fMin, findingsMax: fMax };
  }, [fullEligibleRows]);

  // Cost-axis band (see `costAxisT`): above-mean no-finding Deprioritise assets sit in a
  // reserved band at the top of that half by cost rank, with their own x spread by rank
  // (`bandXTById`). Both from the FULL eligible population, so filters never move them.
  const { costBand, bandX } = useMemo(() => {
    const placed = fullEligibleRows.filter(
      (row): row is AssetWorkspaceRowWithId & { quadrant: QuadrantLabel } => row.quadrant !== null
    );
    return { costBand: bandTById(placed, exposureAxis.mean), bandX: bandXTById(placed, exposureAxis.mean) };
  }, [fullEligibleRows, exposureAxis.mean]);

  // Same-effort groups from the FULL eligible population (key `effort.toFixed(4)`,
  // members sorted by id): each mark's spread slot depends only on that population,
  // so hiding marks (type filter, Top N) never moves the ones still shown. Hidden
  // assets keep their slots reserved. Band assets are excluded (they have their own
  // x spread), so they never widen or shift the other groups.
  const effortGroups = useMemo(() => {
    const groups = new Map<string, string[]>();
    for (const row of fullEligibleRows) {
      if (row.quadrant === null || bandX.has(row.id)) continue;
      const key = row.effortPatternCount.toFixed(4);
      const ids = groups.get(key) ?? [];
      ids.push(row.id);
      groups.set(key, ids);
    }
    const slotById = new Map<string, { index: number; count: number }>();
    for (const ids of groups.values()) {
      ids.sort((a, b) => a.localeCompare(b));
      ids.forEach((id, index) => slotById.set(id, { index, count: ids.length }));
    }
    return slotById;
  }, [fullEligibleRows, bandX]);

  // Plot box size via ResizeObserver; drives the px layout below and re-runs the card
  // placement effect.
  const plotRef = useRef<HTMLDivElement>(null);
  const [plotSize, setPlotSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const plot = plotRef.current;
    if (!plot) return;
    const observer = new ResizeObserver(() => {
      setPlotSize((prev) =>
        prev.width === plot.clientWidth && prev.height === plot.clientHeight
          ? prev
          : { width: plot.clientWidth, height: plot.clientHeight }
      );
    });
    observer.observe(plot);
    return () => observer.disconnect();
  }, []);

  // Every eligible asset as (half, t) per axis. Q14 — the half comes from the row's
  // quadrant LABEL (`quadrantHalves`), never from re-comparing its values to the means,
  // so a mark always sits on the side its label names; only the position within the
  // half (t) comes from the values. Marks sharing the same effort value are spread in
  // t-space by their slot in the full population's group (clamped to [0,1], so never
  // across the divider). High effort = left, high cost = top (both "nearStart").
  // Cost t comes from `costAxisT`: above-mean no-finding Deprioritise assets sit in a
  // reserved band by cost rank, the rest of that half below it (full population only);
  // those band assets take their x t from `bandX` instead of the same-effort spread.
  const baseLayout = useMemo(() => {
    const byId = new Map<string, { highEffort: boolean; highCost: boolean; xT: number; yT: number; diameter: number }>();
    for (const row of fullEligibleRows) {
      if (row.quadrant === null) continue;
      const { highEffort, highCost } = quadrantHalves(row.quadrant);
      const baseXT = twoPartT(row.effortPatternCount, effortMin, effortAxis.mean, effortMax, highEffort);
      const slot = effortGroups.get(row.id);
      const xT = bandX.get(row.id) ?? (slot && slot.count >= 2 ? spreadT(baseXT, slot.index, slot.count) : baseXT);
      const yT = costAxisT({ ...row, quadrant: row.quadrant }, costMin, exposureAxis.mean, costMax, costBand);
      const diameter = bubbleDiameter(row.recommendationCount, findingsMin, findingsMax, bubbleScale);
      byId.set(row.id, { highEffort, highCost, xT, yT, diameter });
    }
    return byId;
  }, [fullEligibleRows, effortGroups, costBand, bandX, effortAxis.mean, exposureAxis.mean, effortMin, effortMax, costMin, costMax, findingsMin, findingsMax, bubbleScale]);

  // Q14 — deterministic px-space collision pass over the FULL eligible population, once
  // the plot box is measured: each centre stays inside its own half's inset box (the
  // same range the scale maps into, so divider and edge clearance never shrink) and is
  // nudged until every pair is at least r1 + r2 + 1px apart. Running it over the full
  // population keeps the rule that shown positions derive from that population only:
  // Top N / the type filter never move the marks still shown. Marks move sideways only
  // (`axis: "x"`), so a mark's height always reads as its cost (or band rank).
  const collision = useMemo(() => {
    const { width, height } = plotSize;
    if (!(width > 0 && height > 0)) return null;
    const items: CollisionItem[] = [];
    for (const [id, b] of baseLayout) {
      const xr = halfRange(b.highEffort, width, axisInset);
      const yr = halfRange(b.highCost, height, axisInset);
      items.push({
        id,
        x: axisOffsetPx(b.highEffort, b.xT, width, axisInset),
        y: axisOffsetPx(b.highCost, b.yT, height, axisInset),
        r: b.diameter / 2,
        bounds: { minX: xr.min, maxX: xr.max, minY: yr.min, maxY: yr.max },
      });
    }
    const start = new Map(items.map((it) => [it.id, it]));
    return { start, ...resolveCollisions(items, { gap: COLLISION_GAP_PX, axis: "x" }) };
  }, [baseLayout, plotSize, axisInset]);

  // The shown marks, positioned from the full-population layout (px after the
  // collision pass; before the first measurement, the same scale as CSS calc()).
  const positioned = useMemo(() => {
    return marks.map((m) => {
      const base = baseLayout.get(m.id);
      const { highEffort, highCost } = quadrantHalves(m.quadrant);
      const pos = collision?.positions.get(m.id);
      const start = collision?.start.get(m.id);
      return {
        ...m,
        diameter: base?.diameter ?? bubbleDiameter(m.findings, findingsMin, findingsMax, bubbleScale),
        left: pos ? `${pos.x}px` : axisOffsetCss(highEffort, base?.xT ?? 0, axisInset),
        top: pos ? `${pos.y}px` : axisOffsetCss(highCost, base?.yT ?? 0, axisInset),
        shiftPx: pos && start ? Math.hypot(pos.x - start.x, pos.y - start.y) : 0,
      };
    });
  }, [marks, baseLayout, collision, findingsMin, findingsMax, bubbleScale, axisInset]);

  // Q14 — gate hooks on the plot box: overlapping pairs among the SHOWN marks after the
  // pass (non-zero only when a crowd cannot fit; nothing is hidden) and the largest
  // distance the pass moved a shown mark.
  const shownIds = useMemo(() => new Set(marks.map((m) => m.id)), [marks]);
  const overlapCount = collision
    ? collision.overlapPairs.filter(([a, b]) => shownIds.has(a) && shownIds.has(b)).length
    : 0;
  const maxShiftPx = positioned.reduce((max, m) => Math.max(max, m.shiftPx), 0);

  // Larger bubbles first so smaller ones sit on top; the selected mark last.
  const drawOrder = useMemo(() => {
    return [...positioned].sort((a, b) => {
      const aSel = a.id === selectedId ? 1 : 0;
      const bSel = b.id === selectedId ? 1 : 0;
      if (aSel !== bSel) return aSel - bSel;
      return b.diameter - a.diameter;
    });
  }, [positioned, selectedId]);

  const onSelectRowById = (id: string) => {
    const row = rows.find((r) => r.id === id);
    if (row) onSelectRow(row);
  };

  // Q18 — the selected mark (if it is plotted) gets the click card; a hovered or
  // focused mark other than it gets the hover card.
  const selectedMark = selectedId === null ? undefined : drawOrder.find((m) => m.id === selectedId);
  const hoverMark =
    hoveredId === null || hoveredId === selectedId ? undefined : drawOrder.find((m) => m.id === hoveredId);

  // Deselect = select the selected row again (the page's `toggleActiveRow` toggles it off).
  const deselect = () => {
    if (selectedMark) onSelectRowById(selectedMark.id);
  };

  // Card placement, measured after layout (before paint) from the real mark and card
  // elements — see `placeCard`. Re-measured when the shown mark, the plot size or any
  // mark position/size (`drawOrder`) changes; the equality guard skips no-op updates.
  const markEls = useRef(new Map<string, HTMLDivElement>());
  const hoverCardRef = useRef<HTMLDivElement>(null);
  const clickCardRef = useRef<HTMLDivElement>(null);
  const [hoverPos, setHoverPos] = useState<CardPos | null>(null);
  const [clickPos, setClickPos] = useState<CardPos | null>(null);
  const hoverMarkId = hoverMark?.id;
  const selectedMarkId = selectedMark?.id;
  useLayoutEffect(() => {
    const plot = plotRef.current;
    const measure = (markId: string | undefined, card: HTMLDivElement | null): CardPos | null => {
      const mark = markId === undefined ? undefined : markEls.current.get(markId);
      return plot && mark && card ? placeCard(mark, card, plot.clientWidth, plot.clientHeight) : null;
    };
    const nextHover = measure(hoverMarkId, hoverCardRef.current);
    const nextClick = measure(selectedMarkId, clickCardRef.current);
    setHoverPos((prev) => (samePos(prev, nextHover) ? prev : nextHover));
    setClickPos((prev) => (samePos(prev, nextClick) ? prev : nextClick));
  }, [hoverMarkId, selectedMarkId, plotSize, drawOrder]);

  // Escape closes the click card.
  useEffect(() => {
    if (!selectedMarkId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const row = rows.find((r) => r.id === selectedMarkId);
      if (row) onSelectRow(row);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedMarkId, rows, onSelectRow]);

  // A click on empty plot area (the box itself or a divider) closes the click card.
  const onPlotClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target === e.currentTarget || target.dataset.plotBackground === "true") deselect();
  };

  const selectedTop = selectedMark ? topFinding(selectedMark.row.byType) : null;
  const typicalCostUsd = Math.exp(exposureAxis.mean);
  const averageEffort = formatOneDecimal(effortAxis.mean);

  return (
    <Flex flexDirection="column" gap={4} style={fillHeight ? { height: "100%", minHeight: 0 } : undefined}>
      <div
        style={{
          display: "flex",
          alignItems: "stretch",
          gap: 8,
          ...(fillHeight && { flex: "1 1 auto", minHeight: PLOT_MIN_HEIGHT_PX + 2 * QUADRANT_NAME_ROW_PX }),
        }}
      >
        {/* Q13d, Step 3 — "Cost ↑" was clipping in the bottom-left corner: the
            vertical-writing-mode Text had no explicit width/centring of its own, so
            it rendered at its natural (short) height, anchored to the column's
            start rather than the plot's real vertical centre. Fixed with an
            explicit fixed-width column that stretches the full height of its
            sibling (the plot box, via the row's own `alignItems: stretch`) and
            centres the label inside it on both axes. */}
        <div
          style={{
            display: "flex",
            flexShrink: 0,
            width: 20,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Text
            style={{
              writingMode: "vertical-rl",
              transform: "rotate(180deg)",
              whiteSpace: "nowrap",
              color: Colors.Text.Neutral.Default,
            }}
          >
            Cost ↑
          </Text>
        </div>
        {/* Q18 — plot column: quadrant-name row, plot box, quadrant-name row. The two
            name rows are fixed height; only the plot box flexes under `fillHeight`. */}
        <div style={{ display: "flex", flexDirection: "column", flex: "1 1 auto", minWidth: 0 }}>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexShrink: 0,
              height: QUADRANT_NAME_ROW_PX,
              padding: "0 8px",
            }}
          >
            <QuadrantName quadrant="plan_and_fund" />
            <QuadrantName quadrant="act_now" />
          </div>
          {/* Q13d, Step 1 — height now comes from the viewport (`PLOT_HEIGHT_CSS`),
              not a fixed square aspect ratio, so the whole map fits on one screen.
              Every child below is a plain HTML overlay positioned with left%/top% —
              never an SVG stretched non-uniformly over this now non-square box (see
              this file's own top-of-file note for why that would distort every mark
              into an ellipse). */}
          <div
            ref={plotRef}
            onClick={onPlotClick}
            data-overlap-count={overlapCount}
            data-max-shift-px={maxShiftPx.toFixed(2)}
            style={{
              position: "relative",
              width: "100%",
              ...(fillHeight ? { flex: "1 1 auto", minHeight: PLOT_MIN_HEIGHT_PX } : { height: PLOT_HEIGHT_CSS }),
            }}
          >
            {/* Two thin, quiet divider lines meeting at the two-part scale's own
                centre — no coloured quadrant background tints (matches the reference
                "Act-First Map" app's own plot). */}
            <div
              data-plot-background="true"
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: "50%",
                width: 1,
                background: Colors.Border.Neutral.Default,
              }}
            />
            <div
              data-plot-background="true"
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                top: "50%",
                height: 1,
                background: Colors.Border.Neutral.Default,
              }}
            />
            {/* Marks — real, fixed-px circles (true circles regardless of the box's
                own aspect ratio), positioned with the inset left/top computed above.
                Q18 — keyboard reachable: focus shows the hover card, Enter/Space
                selects. While a mark is selected, the others dim. */}
            {drawOrder.map((m) => {
              const isHovered = hoveredId === m.id;
              const isSelected = m.id === selectedId;
              const color = QUADRANT_COLORS[m.quadrant];
              const diameter = m.diameter + (isSelected ? 4 : isHovered ? 3 : 0);
              const boxShadow = isSelected
                ? `0 0 0 3px ${Colors.Background.Base.Default}, 0 0 0 5px ${color}`
                : isHovered
                  ? `0 0 0 3px ${color}66`
                  : "none";
              const opacity = isSelected || isHovered ? 1 : selectedMark ? 0.35 : 0.85;
              return (
                <div
                  key={m.id}
                  ref={(el) => {
                    if (el) markEls.current.set(m.id, el);
                    else markEls.current.delete(m.id);
                  }}
                  role="button"
                  tabIndex={0}
                  aria-label={`${displayLabel(m)}, ${QUADRANT_LABEL[m.quadrant]}, ${formatUsd(m.costUsd)}`}
                  onClick={() => onSelectRowById(m.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectRowById(m.id);
                    }
                  }}
                  onMouseEnter={() => setHoveredId(m.id)}
                  onMouseLeave={() => setHoveredId((id) => (id === m.id ? null : id))}
                  onFocus={() => setHoveredId(m.id)}
                  onBlur={() => setHoveredId((id) => (id === m.id ? null : id))}
                  style={{
                    position: "absolute",
                    left: m.left,
                    top: m.top,
                    width: diameter,
                    height: diameter,
                    // Q14 — border-box: the 1px border sits inside the diameter, so the
                    // drawn circle is exactly `diameter` wide (was diameter + 2px).
                    boxSizing: "border-box",
                    borderRadius: "50%",
                    background: color,
                    opacity,
                    border: `1px solid ${Colors.Background.Base.Default}`,
                    boxShadow,
                    transform: "translate(-50%, -50%)",
                    cursor: "pointer",
                    transition: "box-shadow 0.1s ease-out",
                  }}
                />
              );
            })}
            {/* Q18 — hover card (replaces the per-mark Strato Tooltip anchors). */}
            {hoverMark && (
              <div
                ref={hoverCardRef}
                style={{
                  ...CARD_STYLE,
                  left: hoverPos?.left ?? 0,
                  top: hoverPos?.top ?? 0,
                  visibility: hoverPos ? "visible" : "hidden",
                  maxWidth: HOVER_CARD_MAX_WIDTH_PX,
                  padding: "8px 10px",
                  pointerEvents: "none",
                  zIndex: 2,
                }}
              >
                <Flex flexDirection="column" gap={2}>
                  <Flex alignItems="center" gap={6}>
                    <span
                      style={{
                        flexShrink: 0,
                        width: 8,
                        height: 8,
                        borderRadius: "50%",
                        background: QUADRANT_COLORS[hoverMark.quadrant],
                      }}
                    />
                    <Text textStyle="base-emphasized" style={{ color: Colors.Text.Neutral.Default }}>{displayLabel(hoverMark)}</Text>
                  </Flex>
                  <Text style={{ color: Colors.Text.Neutral.Subdued }}>
                    {formatUsd(hoverMark.costUsd)} · {hoverMark.findings}{" "}
                    {hoverMark.findings === 1 ? "finding" : "findings"} · {hoverMark.effort}{" "}
                    {hoverMark.effort === 1 ? "query" : "queries"} to change
                    {hoverMark.truncated ? " (showing 10)" : ""}
                  </Text>
                  <Text textStyle="small" style={{ color: Colors.Text.Neutral.Subdued }}>Click for details</Text>
                </Flex>
              </div>
            )}
            {/* Q18 — click card for the selected mark. */}
            {selectedMark && !hideClickCard && (
              <div
                ref={clickCardRef}
                onClick={(e) => e.stopPropagation()}
                style={{
                  ...CARD_STYLE,
                  left: clickPos?.left ?? 0,
                  top: clickPos?.top ?? 0,
                  visibility: clickPos ? "visible" : "hidden",
                  width: CLICK_CARD_WIDTH_PX,
                  padding: 12,
                  zIndex: 3,
                }}
              >
                <Flex flexDirection="column" gap={12}>
                  <Flex justifyContent="space-between" alignItems="flex-start" gap={8}>
                    <Flex flexDirection="column" gap={2} style={{ minWidth: 0 }}>
                      <Text textStyle="base-emphasized" style={{ color: Colors.Text.Neutral.Default, overflowWrap: "anywhere" }}>
                        {displayLabel(selectedMark)}
                      </Text>
                      <Text textStyle="small" style={{ color: Colors.Text.Neutral.Subdued }}>
                        {selectedMark.row.assetType}
                        {selectedMark.row.documentId ? ` · ${selectedMark.row.documentId.slice(0, 8)}` : ""}
                      </Text>
                    </Flex>
                    <Button size="condensed" aria-label="Close" onClick={deselect}>
                      ×
                    </Button>
                  </Flex>
                  <span
                    style={{
                      alignSelf: "flex-start",
                      padding: "2px 8px",
                      borderRadius: 999,
                      background: QUADRANT_COLORS[selectedMark.quadrant],
                      color: Colors.Text.Neutral.OnAccent.Default,
                      ...TYPE.smallEmphasized,
                    }}
                  >
                    {QUADRANT_LABEL[selectedMark.quadrant]}
                  </span>
                  {/* Values never break mid-number (e.g. "$2,770.75"): each column is at
                      least its nowrap value's width; labels still wrap between words. */}
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(min-content, 1fr))", gap: 6 }}>
                    {[
                      { label: "Cost", value: formatUsd(selectedMark.costUsd) },
                      { label: "Findings", value: String(selectedMark.findings) },
                      { label: "Queries to change", value: String(selectedMark.effort) },
                    ].map((tile) => (
                      <div
                        key={tile.label}
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          gap: 2,
                          padding: "6px 8px",
                          border: `1px solid ${Colors.Border.Neutral.Default}`,
                          borderRadius: 6,
                          minWidth: 0,
                        }}
                      >
                        <Text textStyle="small" style={{ color: Colors.Text.Neutral.Subdued }}>{tile.label}</Text>
                        <Text
                          textStyle={tile.value.length > 10 ? "small-emphasized" : "base-emphasized"}
                          style={{ color: Colors.Text.Neutral.Default, whiteSpace: "nowrap" }}
                        >
                          {tile.value}
                        </Text>
                      </div>
                    ))}
                  </div>
                  {/* "Why" lines compare the values to the means for display only (the
                      mark's side comes from its label): costLog > exposureAxis.mean (log
                      space; shown as its exp), and effort < effortAxis.mean. */}
                  <Flex flexDirection="column" gap={2}>
                    <Text style={{ color: Colors.Text.Neutral.Default }}>Why {QUADRANT_LABEL[selectedMark.quadrant]}</Text>
                    <Text style={{ color: Colors.Text.Neutral.Subdued }}>
                      {selectedMark.costLog > exposureAxis.mean ? "▲" : "▼"} Cost {formatUsd(selectedMark.costUsd)},{" "}
                      {selectedMark.costLog > exposureAxis.mean ? "above" : "below"} the typical{" "}
                      {formatUsd(typicalCostUsd)}
                    </Text>
                    <Text style={{ color: Colors.Text.Neutral.Subdued }}>
                      {selectedMark.effort < effortAxis.mean
                        ? `▲ ${selectedMark.effort} ${selectedMark.effort === 1 ? "query" : "queries"} to change, fewer than the average of ${averageEffort}`
                        : `▼ ${selectedMark.effort} ${selectedMark.effort === 1 ? "query" : "queries"} to change, at or above the average of ${averageEffort}`}
                    </Text>
                  </Flex>
                  {selectedTop && (
                    <div
                      style={{
                        borderTop: `1px solid ${Colors.Border.Neutral.Default}`,
                        paddingTop: 8,
                        ...TYPE.small,
                        color: Colors.Text.Neutral.Subdued,
                      }}
                    >
                      {onOpenFindingType ? (
                        <button
                          type="button"
                          onClick={() => onOpenFindingType(selectedMark.id, selectedTop.type)}
                          style={{
                            padding: 0,
                            border: "none",
                            background: "none",
                            font: "inherit",
                            textAlign: "left",
                            color: Colors.Text.Primary.Default,
                            textDecoration: "underline",
                            cursor: "pointer",
                          }}
                        >
                          Top finding: {FINDING_TYPE_LABEL[selectedTop.type]} ({selectedTop.count} of {selectedTop.total})
                        </button>
                      ) : (
                        <Text textStyle="small" style={{ color: Colors.Text.Neutral.Subdued }}>
                          Top finding: {FINDING_TYPE_LABEL[selectedTop.type]} ({selectedTop.count} of {selectedTop.total})
                        </Text>
                      )}
                    </div>
                  )}
                </Flex>
              </div>
            )}
          </div>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexShrink: 0,
              height: QUADRANT_NAME_ROW_PX,
              padding: "0 8px",
            }}
          >
            <QuadrantName quadrant="deprioritise" />
            <QuadrantName quadrant="quick_win" />
          </div>
        </div>
      </div>
      {/* Q13d, Step 3 — standard (not subdued) text colour, so this reads clearly
          at a glance rather than blending into the background. */}
      <div style={{ textAlign: "center" }}>
        <Text style={{ color: Colors.Text.Neutral.Default }}>Easier to fix →</Text>
      </div>
      <Text style={{ color: Colors.Text.Neutral.Subdued }}>
        {cohortLabel} · Easier to fix = fewer distinct queries to change · Bubble size = number of findings
      </Text>
    </Flex>
  );
}
