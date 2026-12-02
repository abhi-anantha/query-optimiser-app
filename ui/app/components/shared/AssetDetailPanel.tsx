import React, { useEffect, useRef, useState } from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Strong } from "@dynatrace/strato-components/typography";
import { Button } from "@dynatrace/strato-components/buttons";
import { Tab, Tabs } from "@dynatrace/strato-components/navigation";
import { ProgressCircle } from "@dynatrace/strato-components/content";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { XmarkIcon } from "@dynatrace/strato-icons";
import { abbreviateNumber } from "@dynatrace-sdk/units";
import { buildAnomalyOptimiserAppLink, buildDocumentDeepLink } from "../../lib/deepLink";
import { formatGiB, formatUsd, maskEmail } from "../../lib/format";
import { QueryBlock } from "./RealQueryDqlField";
import { DuplicateDocumentList } from "./DuplicateDocumentList";
import { InfoTooltip } from "../InfoTooltip";
import {
  ACTUAL_ASSET_COST_EXPLANATION,
  RECOMMENDATION_ASSOCIATED_COST_EXPLANATION,
  isTileResolutionApplicable,
} from "../assetWorkspace/AssetWorkspaceDetailPanel";
import type { AssetWorkspaceRowWithId } from "../assetWorkspace/AssetWorkspaceTable";
import { ZERO_FINDING_EXPLANATION } from "../../types/assetWorkspace";
import type { QueryEvidencePattern } from "../../types/assetWorkspace";
import {
  FINDING_TYPE_ORDER,
  patternHasType,
  FINDING_TYPE_WHY,
  FINDING_TYPE_GUIDANCE,
  RESOLUTION_STATUS_ORDER,
  RESOLUTION_STATUS_TEXT,
} from "./findingPresentation";
import { QuadrantAssistBox } from "../quadrant/QuadrantAssistBox";
import { FINDING_TYPE_LABEL, QUADRANT_COLORS, QUADRANT_LABEL, shortLabel } from "../quadrant/QuadrantMap";
import { clubbedMemberText } from "../../lib/assetLabels";
import { assetDisplayLabel, assetDisplayTitle, type DocumentLabels } from "../../lib/privateAssetLabel";
import {
  displayedExecutions,
  NO_QUERY_TEXT_AVAILABLE,
  zeroFindingListedReason,
  zeroFindingQueryEvidence,
} from "../../lib/zeroFindingReason";
import type { FindingTypeKey } from "../quadrant/QuadrantMap";
import { normalizeQueryText } from "../../lib/queryMatch";
import { BilledQueryEntry } from "./BilledQueryEntry";
import type { QueriesBilledRow } from "../../types/queriesBilled";
import { TYPE } from "../../lib/typography";

// R6 — the shared asset details panel (was components/quadrant/QuadrantDetailPanel.tsx,
// moved and renamed with no change for the classic Quadrant tab). Used by the classic
// Quadrant tab (variant "classic", the default) and the new Prioritise tab (variant
// "new": tab titles Findings / Evidence / Ask Assist, same content); Explore (the Queries
// page) also passes `billedQueries`.
// Q18-C — the Quadrant tab's own details panel, replacing its use of
// AssetWorkspaceDetailPanel (Asset Workspace and Attribution keep that one, unchanged).
// Q19-0a — no longer a `PageLayout.Details` panel: a plain container that fills the
// Quadrant page's own grid column (pages/Quadrant.css `.quadrant-detail-pane`), so it
// starts below the main tab strip instead of at the top of the page. Header and tab
// bar stay fixed; only the selected tab's body scrolls. Field wording and cost
// explanations are reused from AssetWorkspaceDetailPanel rather than restated.

const TAB_DETAILS = 0;
const TAB_EVIDENCE = 1;
const TAB_RECOMMENDATIONS = 2;

/** "9.1K": @dynatrace-sdk/units' own abbreviation (one decimal). */
function formatCompactCount(value: number): string {
  const { formattedValue, postfix } = abbreviateNumber(value, undefined, { maximumFractionDigits: 1 });
  return `${formattedValue}${postfix}`;
}

const SUBDUED_STYLE: React.CSSProperties = { color: Colors.Text.Neutral.Subdued };

const SECTION_HEADING_STYLE: React.CSSProperties = {
  ...TYPE.smallEmphasized,
  color: Colors.Text.Neutral.Subdued,
};

const LINK_BUTTON_STYLE: React.CSSProperties = {
  padding: 0,
  border: "none",
  background: "none",
  font: "inherit",
  textAlign: "left",
  color: Colors.Text.Primary.Default,
  textDecoration: "underline",
  cursor: "pointer",
};

const SMALL_CHIP_STYLE: React.CSSProperties = {
  display: "inline-block",
  padding: "0 6px",
  borderRadius: 4,
  border: `1px solid ${Colors.Border.Neutral.Default}`,
  ...TYPE.small,
  color: Colors.Text.Neutral.Default,
};

const TILE_CHIP_STYLE: React.CSSProperties = {
  display: "inline-block",
  padding: "0 6px",
  borderRadius: 4,
  background: Colors.Background.Container.Neutral.Default,
  ...TYPE.small,
  color: Colors.Text.Neutral.Default,
};

const SCROLL_BODY_STYLE: React.CSSProperties = { flex: "1 1 0", minHeight: 0, overflowY: "auto" };

const TAB_FILL_STYLE: React.CSSProperties = { display: "flex", flexDirection: "column", height: "100%", minHeight: 0 };

/** A plain `<button>` that swaps in `hoverStyle` while hovered (inline styles have no `:hover`). */
function HoverButton({
  style,
  hoverStyle,
  onClick,
  children,
  ariaLabel,
}: {
  style: React.CSSProperties;
  hoverStyle: React.CSSProperties;
  onClick: () => void;
  children: React.ReactNode;
  ariaLabel?: string;
}) {
  const [hovered, setHovered] = useState(false);
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{ font: "inherit", textAlign: "left", cursor: "pointer", ...style, ...(hovered ? hoverStyle : {}) }}
    >
      {children}
    </button>
  );
}

function SectionHeading({ children }: { children: React.ReactNode }) {
  return <div style={SECTION_HEADING_STYLE}>{children}</div>;
}

export interface AssetDetailFocus {
  rowId: string;
  findingType: FindingTypeKey;
  /** Changes on every request, so asking for the same row/type twice still applies. */
  nonce: number;
}

export interface AssetDetailPanelProps {
  /** The selected asset; the Quadrant page renders the panel only while one is selected. */
  row: AssetWorkspaceRowWithId;
  /** The header's close (×) button. */
  onClose: () => void;
  /** Controlled navigation request (the map's "Top finding" link): when it changes and
   * `rowId` matches `row.id`, the panel switches to Evidence filtered to `findingType`. */
  focus?: AssetDetailFocus | null;
  /** The window the Quadrant data was computed for (quadrant.cohort.from / .to), sent
   * to the Ask Assist call. */
  from: string;
  to: string;
  /** R6 — "classic" (default): the classic Quadrant tab's titles, unchanged (Details /
   * Evidence / Recommendations). "new": the redesign's titles (Findings / Evidence /
   * Ask Assist) over the same content. */
  variant?: AssetDetailVariant;
  /** R7b-2 round 2 (Queries only) — the asset's billed queries (api/queriesBilled rows of
   * this asset) and the clicked one. When set, Evidence lists these queries (full DQL on
   * expand), the clicked one pinned first, and the census patterns no billed query matches
   * below them. Absent on Prioritise and the classic Quadrant tab, which are unchanged. */
  billedQueries?: AssetBilledQueries;
  /** Document labels (variant "new" only): the header reads "Private Dashboard 80e5cbcb…"
   * or "<name> Dashboard". Display only (never in the Ask Assist request, which sends the
   * asset id). Ignored by the classic variant. */
  documentLabels?: DocumentLabels;
  /** R10 (Explore, variant "new" only): the census for this window is still loading, so
   * `row` is the stand-in built from the asset's billed queries (no findings yet). The
   * Findings tab and the Findings card show "Loading findings…"; Evidence works as usual.
   * When the census row arrives the panel keeps its tab and scroll (same row id). */
  censusPending?: boolean;
  /** R10 (Explore, variant "new" only): the census request failed. The Findings tab says
   * so with a Retry link (`onCensusRetry`); Evidence stays usable. */
  censusFailed?: boolean;
  onCensusRetry?: () => void;
}

export interface AssetBilledQueries {
  rows: QueriesBilledRow[];
  /** queryKey of the row clicked in the Queries table. */
  selectedKey: string | null;
  /** The queriesBilled window (the key for api/queryTextByKey). */
  from: string;
  to: string;
}

/** Indexes of the census evidence patterns a billed query matches, by `normalizeQueryText`
 * (lib/queryMatch.ts, the key the backend groups patterns by). A preview cut at 200
 * characters matches the patterns it is the start of. */
function matchedPatternIndexes(row: QueriesBilledRow, patterns: QueryEvidencePattern[]): number[] {
  if (row.queryText === null) return [];
  const key = normalizeQueryText(row.queryText);
  if (!key) return [];
  const out: number[] = [];
  patterns.forEach((pattern, index) => {
    const patternKey = normalizeQueryText(pattern.patternText);
    if (row.queryTextTruncated ? patternKey.startsWith(key) : patternKey === key) out.push(index);
  });
  return out;
}

export type AssetDetailVariant = "classic" | "new";

/** R10: the census behind the open row is still loading ("pending") or failed ("failed");
 * null once it is in (or for the classic variant). */
type CensusState = "pending" | "failed" | null;

const VARIANT_TEXT: Record<AssetDetailVariant, { details: string; recommendations: string; seeRecommendation: string }> = {
  classic: { details: "Details", recommendations: "Recommendations", seeRecommendation: "See recommendation →" },
  new: { details: "Findings", recommendations: "Ask Assist", seeRecommendation: "Ask Assist →" },
};

// Fills its grid cell (a definite height): a flex column, so the body below can pin
// its header and tab bar and scroll only the selected tab's body.
const PANEL_ROOT_STYLE: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  height: "100%",
  minHeight: 0,
  boxSizing: "border-box",
  padding: 16,
  overflow: "hidden",
};

export function AssetDetailPanel({
  row,
  onClose,
  focus,
  from,
  to,
  variant = "classic",
  billedQueries,
  documentLabels,
  censusPending,
  censusFailed,
  onCensusRetry,
}: AssetDetailPanelProps) {
  // Classic never shows the census state (unchanged).
  const censusState: CensusState = variant !== "new" ? null : censusPending ? "pending" : censusFailed ? "failed" : null;
  return (
    <div style={PANEL_ROOT_STYLE}>
      {/* Keyed by row id, so tab, filter, focused pattern and expanded DQL all reset
          whenever a different asset is selected. */}
      <AssetDetailBody
        key={row.id}
        row={row}
        focus={focus?.rowId === row.id ? focus : null}
        onClose={onClose}
        from={from}
        to={to}
        variant={variant}
        billedQueries={billedQueries ?? null}
        documentLabels={variant === "new" ? documentLabels : undefined}
        censusState={censusState}
        onCensusRetry={onCensusRetry}
      />
    </div>
  );
}

function AssetDetailBody({
  row,
  focus,
  onClose,
  from,
  to,
  variant,
  billedQueries,
  documentLabels,
  censusState,
  onCensusRetry,
}: {
  row: AssetWorkspaceRowWithId;
  focus: AssetDetailFocus | null;
  onClose: () => void;
  from: string;
  to: string;
  variant: AssetDetailVariant;
  billedQueries: AssetBilledQueries | null;
  documentLabels: DocumentLabels | undefined;
  censusState: CensusState;
  onCensusRetry: (() => void) | undefined;
}) {
  const text = VARIANT_TEXT[variant];
  // The new view's panel: users as a list, Recommendation-associated cost hidden.
  const isNewDetail = variant === "new";
  const billed = billedQueries;
  const selectedBilledKey = billed?.selectedKey ?? null;
  const [tab, setTab] = useState(focus || selectedBilledKey ? TAB_EVIDENCE : TAB_DETAILS);
  const [filterType, setFilterType] = useState<FindingTypeKey | null>(focus ? focus.findingType : null);
  const [focusedPatternIndex, setFocusedPatternIndex] = useState<number | null>(null);
  const [expandedDql, setExpandedDql] = useState<ReadonlySet<number>>(() => new Set());
  // A focused pattern is scrolled into view when Evidence shows.
  const [scrollToPattern, setScrollToPattern] = useState<number | null>(null);

  // A focus request already applied by the initial state above is not re-applied.
  const appliedNonce = useRef<number | null>(focus?.nonce ?? null);
  useEffect(() => {
    if (!focus || focus.nonce === appliedNonce.current) return;
    appliedNonce.current = focus.nonce;
    setTab(TAB_EVIDENCE);
    setFilterType(focus.findingType);
    setFocusedPatternIndex(null);
  }, [focus]);

  const patternRefs = useRef(new Map<number, HTMLDivElement>());
  useEffect(() => {
    if (tab !== TAB_EVIDENCE || scrollToPattern === null) return;
    patternRefs.current.get(scrollToPattern)?.scrollIntoView({ block: "nearest" });
    setScrollToPattern(null);
  }, [tab, scrollToPattern]);

  // R7b-2 round 2 — billed queries (Queries only): expanded entries, and the clicked one
  // scrolled into view on Evidence. A click on another row of the same asset re-applies.
  const [expandedBilled, setExpandedBilled] = useState<ReadonlySet<string>>(
    () => new Set(selectedBilledKey ? [selectedBilledKey] : [])
  );
  const [scrollToBilled, setScrollToBilled] = useState<string | null>(selectedBilledKey);
  const appliedBilledKey = useRef<string | null>(selectedBilledKey);
  useEffect(() => {
    if (!selectedBilledKey || selectedBilledKey === appliedBilledKey.current) return;
    appliedBilledKey.current = selectedBilledKey;
    setTab(TAB_EVIDENCE);
    setFilterType(null);
    setFocusedPatternIndex(null);
    setExpandedBilled((prev) => new Set(prev).add(selectedBilledKey));
    setScrollToBilled(selectedBilledKey);
  }, [selectedBilledKey]);
  const billedRefs = useRef(new Map<string, HTMLDivElement>());
  useEffect(() => {
    if (tab !== TAB_EVIDENCE || scrollToBilled === null) return;
    billedRefs.current.get(scrollToBilled)?.scrollIntoView({ block: "nearest" });
    setScrollToBilled(null);
  }, [tab, scrollToBilled]);
  const showSelectedInEvidence = () => {
    if (!selectedBilledKey) return;
    setTab(TAB_EVIDENCE);
    setFilterType(null);
    setFocusedPatternIndex(null);
    setExpandedBilled((prev) => new Set(prev).add(selectedBilledKey));
    setScrollToBilled(selectedBilledKey);
  };
  const toggleBilled = (key: string) =>
    setExpandedBilled((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const label = assetDisplayLabel(row, shortLabel(row), documentLabels);
  const labelTitle = assetDisplayTitle(row, documentLabels);
  const patterns = row.queryEvidencePatterns;
  const deepLink = !row.isNotAttributable ? buildDocumentDeepLink(row.appType, row.documentId) : null;
  const showTileResolution = isTileResolutionApplicable(row.assetType);
  const focusedPattern = focusedPatternIndex !== null ? patterns[focusedPatternIndex] : undefined;
  // Q21 — a zero-recommendation asset (shown from the "Cost outside this map" list) has
  // no findings or flagged patterns: the panel says why it is listed and shows its own
  // query text instead.
  const isZeroFinding = row.recommendationCount === 0;
  const zeroFindingTexts = isZeroFinding ? zeroFindingQueryEvidence(row) : [];
  const zeroFindingEvidence =
    zeroFindingTexts.length > 0 ? (
      <Flex flexDirection="column" gap={6}>
        {zeroFindingTexts.map(({ label: textLabel, text }) => (
          <Flex key={textLabel} flexDirection="column" gap={2}>
            <span style={{ ...TYPE.smallEmphasized, ...SUBDUED_STYLE }}>{textLabel}</span>
            <QueryBlock text={text} />
          </Flex>
        ))}
      </Flex>
    ) : (
      <div>{NO_QUERY_TEXT_AVAILABLE}</div>
    );

  const goToDetails = () => {
    setTab(TAB_DETAILS);
    setFilterType(null);
    setFocusedPatternIndex(null);
  };
  const openEvidence = (type: FindingTypeKey | null) => {
    setTab(TAB_EVIDENCE);
    setFilterType(type);
    setFocusedPatternIndex(null);
  };
  const onTabChange = (index: number) => {
    if (index === TAB_DETAILS) goToDetails();
    else setTab(index);
  };
  const toggleDql = (index: number) =>
    setExpandedDql((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });

  // R7b-2 round 2 — the asset's billed queries, costliest first, the clicked one pinned
  // first; each with the census patterns it matches.
  const billedEntries = billed
    ? [...billed.rows]
        .sort((a, b) => b.billedCost - a.billedCost)
        .sort((a, b) => Number(b.queryKey === selectedBilledKey) - Number(a.queryKey === selectedBilledKey))
        .map((billedRow) => ({ row: billedRow, patternIndexes: matchedPatternIndexes(billedRow, patterns) }))
    : [];
  const selectedBilledRow = billedEntries.find((e) => e.row.queryKey === selectedBilledKey)?.row ?? null;
  const matchedPatterns = new Set(billedEntries.flatMap((e) => e.patternIndexes));

  // ---- Header ---------------------------------------------------------------------

  const executions = displayedExecutions(row);
  const statTileStyle: React.CSSProperties = {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    padding: "6px 8px",
    border: `1px solid ${Colors.Border.Neutral.Default}`,
    borderRadius: 6,
    minWidth: 0,
    background: "none",
  };
  const statLabel = (text: string) => <span style={{ ...TYPE.small, ...SUBDUED_STYLE }}>{text}</span>;
  const statValue = (text: string) => (
    <span
      style={{
        fontWeight: TYPE.emphasisWeight,
        fontVariantNumeric: "tabular-nums",
        color: Colors.Text.Neutral.Default,
        overflowWrap: "anywhere",
      }}
    >
      {text}
    </span>
  );

  const header = (
    <Flex flexDirection="column" gap={8} style={{ flexShrink: 0 }}>
      <Flex justifyContent="space-between" alignItems="flex-start" gap={8}>
        <Flex flexDirection="column" gap={2} style={{ minWidth: 0 }}>
          <span style={{ ...TYPE.small, ...SUBDUED_STYLE }}>
            {row.assetType}
          </span>
          <span
            title={labelTitle}
            style={{ ...TYPE.heading5, color: Colors.Text.Neutral.Default, overflowWrap: "anywhere" }}
          >
            {label}
          </span>
        </Flex>
        <Button aria-label="Close details" onClick={onClose} style={{ flexShrink: 0 }}>
          <XmarkIcon />
        </Button>
      </Flex>
      <Flex alignItems="center" flexWrap="wrap" gap={8}>
        {row.quadrant && (
          <span
            style={{
              padding: "2px 8px",
              borderRadius: 999,
              background: QUADRANT_COLORS[row.quadrant],
              color: Colors.Text.Neutral.OnAccent.Default,
              ...TYPE.smallEmphasized,
            }}
          >
            {QUADRANT_LABEL[row.quadrant]}
          </span>
        )}
        {row.isNotAttributable ? (
          <span style={{ ...TYPE.small, ...SUBDUED_STYLE }}>
            {row.assetType === "Query API / Integration"
              ? `${row.assetType}: ${row.sourceContext}`
              : `${row.assetType} (aggregate — not a single document)`}
            {row.sourceContextExplanation && <> {row.sourceContextExplanation}</>}
          </span>
        ) : (
          <>
            <span style={{ ...TYPE.small, overflowWrap: "anywhere", ...SUBDUED_STYLE }}>{row.documentId}</span>
            {deepLink && (
              <a href={deepLink} target="_blank" rel="noopener noreferrer" style={{ ...TYPE.small }}>
                Open in {row.appType || "Dynatrace"} ↗
              </a>
            )}
          </>
        )}
      </Flex>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 6 }}>
        <div style={statTileStyle}>
          {statLabel("Cost")}
          {statValue(row.hasActualCost ? formatUsd(row.actualAssetCostUsd) : "—")}
        </div>
        <div style={statTileStyle}>
          {statLabel("Findings")}
          {censusState === "pending" ? (
            <Flex alignItems="center" gap={4} style={{ minWidth: 0 }}>
              <ProgressCircle value="indeterminate" size="small" aria-label="Loading findings" />
              <span style={{ ...TYPE.small, overflowWrap: "anywhere", ...SUBDUED_STYLE }}>Loading findings…</span>
            </Flex>
          ) : censusState === "failed" ? (
            statValue("—")
          ) : (
            statValue(String(row.recommendationCount))
          )}
        </div>
        <HoverButton
          style={statTileStyle}
          hoverStyle={{ borderColor: Colors.Border.Primary.Default }}
          onClick={() => openEvidence(null)}
          ariaLabel={
            billed
              ? `Queries: ${billed.rows.length}. Show all billed queries in Evidence`
              : `Queries: ${row.effortPatternCount}. Show all query patterns in Evidence`
          }
        >
          {statLabel("Queries ›")}
          {statValue(String(billed ? billed.rows.length : row.effortPatternCount))}
        </HoverButton>
        <div style={statTileStyle}>
          {statLabel("Executions")}
          {statValue(formatCompactCount(executions))}
        </div>
      </div>
      {row.costIncomplete && (
        <span style={{ ...TYPE.small, color: Colors.Text.Warning.Default }}>
          Incomplete cost: some billing queries failed after retry, so this is an undercount.
        </span>
      )}
      {selectedBilledRow && (
        <span style={{ ...TYPE.small, ...SUBDUED_STYLE }}>
          {`Selected query · ${formatUsd(selectedBilledRow.billedCost)} · ${selectedBilledRow.executions.toLocaleString(
            "en-US"
          )} executions · `}
          <button type="button" onClick={showSelectedInEvidence} style={LINK_BUTTON_STYLE}>
            View in Evidence
          </button>
        </span>
      )}
    </Flex>
  );

  // ---- Breadcrumb -----------------------------------------------------------------

  const separator = <span style={SUBDUED_STYLE}> › </span>;
  const filterCrumb = filterType ? FINDING_TYPE_LABEL[filterType] : billed ? "All billed queries" : "All patterns";
  const breadcrumb = (
    <nav aria-label="Breadcrumb" style={{ ...TYPE.small, flexShrink: 0, paddingBottom: 8, ...SUBDUED_STYLE }}>
      <button type="button" onClick={goToDetails} style={LINK_BUTTON_STYLE}>
        {label}
      </button>
      {separator}
      {tab === TAB_EVIDENCE ? (
        <span>{filterCrumb}</span>
      ) : focusedPatternIndex !== null ? (
        <>
          <button type="button" onClick={() => setTab(TAB_EVIDENCE)} style={LINK_BUTTON_STYLE}>
            {filterCrumb}
          </button>
          {separator}
          <span>Pattern {focusedPatternIndex + 1}</span>
        </>
      ) : (
        <span>{text.recommendations}</span>
      )}
    </nav>
  );

  // ---- Details tab ----------------------------------------------------------------

  const maxTypeCount = Math.max(1, ...FINDING_TYPE_ORDER.map((type) => row.byType[type]));
  const findingRowGrid: React.CSSProperties = {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) 96px 32px 12px",
    alignItems: "center",
    gap: 8,
    width: "100%",
    boxSizing: "border-box",
    padding: "4px 6px",
    border: "none",
    borderRadius: 4,
    background: "none",
    color: Colors.Text.Neutral.Default,
  };
  const findingBar = (count: number) => (
    <div style={{ height: 6, borderRadius: 3, background: Colors.Background.Container.Neutral.Default }}>
      <div
        style={{
          height: 6,
          borderRadius: 3,
          width: `${(count / maxTypeCount) * 100}%`,
          background: Colors.Background.Container.Primary.Accent,
        }}
      />
    </div>
  );

  const kvKey = (text: React.ReactNode) => <div style={SUBDUED_STYLE}>{text}</div>;
  const kvValue = (content: React.ReactNode) => (
    <div style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", overflowWrap: "anywhere" }}>{content}</div>
  );

  // R10 (variant "new"): shown in Findings and Ask Assist while the census behind this row
  // is loading or failed, instead of a "no findings" message the census may contradict.
  const censusStateNode =
    censusState === "pending" ? (
      <Flex alignItems="center" gap={8} role="status">
        <ProgressCircle value="indeterminate" size="small" aria-label="Loading findings" />
        <span style={SUBDUED_STYLE}>Loading findings…</span>
      </Flex>
    ) : censusState === "failed" ? (
      <div role="alert">
        Findings couldn&apos;t be loaded
        {onCensusRetry && (
          <>
            {" · "}
            <button type="button" onClick={onCensusRetry} style={LINK_BUTTON_STYLE}>
              Retry
            </button>
          </>
        )}
      </div>
    ) : null;

  const detailsTab = (
    <div style={{ height: "100%", overflowY: "auto" }}>
      <Flex flexDirection="column" gap={20}>
        <Flex flexDirection="column" gap={6}>
          {row.hasActualCost && !censusState && <Strong>Estimated saving · {formatUsd(row.estimatedSavingsUsd ?? 0)}</Strong>}
          <SectionHeading>Findings by type</SectionHeading>
          {censusState ? (
            censusStateNode
          ) : row.recommendationCount === 0 ? (
            <Flex flexDirection="column" gap={2}>
              <div>
                <Strong>{row.zeroFindingStatusMessage || "No current governance finding."}</Strong>
              </div>
              {row.hasActualCost && (
                <div>
                  {ZERO_FINDING_EXPLANATION} See the Recommendations tab's own finding-type definitions for what each
                  one currently checks.
                </div>
              )}
            </Flex>
          ) : (
            <>
              <span style={{ ...TYPE.small, ...SUBDUED_STYLE }}>Select a type to see its query patterns in Evidence.</span>
              <Flex flexDirection="column" gap={2}>
                {FINDING_TYPE_ORDER.map((type) => {
                  const count = row.byType[type];
                  if (count === 0) {
                    return (
                      <div key={type} style={{ ...findingRowGrid, ...SUBDUED_STYLE }}>
                        <span>{FINDING_TYPE_LABEL[type]}</span>
                        {findingBar(0)}
                        <span style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>0</span>
                        <span />
                      </div>
                    );
                  }
                  return (
                    <HoverButton
                      key={type}
                      style={findingRowGrid}
                      hoverStyle={{ background: Colors.Background.Field.Neutral.DefaultHover }}
                      onClick={() => openEvidence(type)}
                      ariaLabel={`${FINDING_TYPE_LABEL[type]}: ${count}. Show its query patterns in Evidence`}
                    >
                      <span>{FINDING_TYPE_LABEL[type]}</span>
                      {findingBar(count)}
                      <span style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{count}</span>
                      <span style={SUBDUED_STYLE}>›</span>
                    </HoverButton>
                  );
                })}
              </Flex>
            </>
          )}
        </Flex>

        <Flex flexDirection="column" gap={6}>
          <SectionHeading>Usage and cost</SectionHeading>
          {/* New view: affected users as a compact bordered list above the grid */}
          {isNewDetail && (
            <Flex flexDirection="column" gap={4}>
              {kvKey(`Affected users · ${row.affectedUsers.length}`)}
              {row.affectedUsers.length === 0 ? (
                <div>—</div>
              ) : (
                <div
                  style={{
                    border: `1px solid ${Colors.Border.Neutral.Default}`,
                    borderRadius: 6,
                    maxHeight: 168,
                    overflowY: "auto",
                    textAlign: "left",
                  }}
                >
                  {row.affectedUsers.map((user, i) => {
                    const masked = maskEmail(user);
                    return (
                      <div
                        key={`${i}-${masked}`}
                        title={masked}
                        style={{
                          padding: "4px 8px",
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          borderTop: i === 0 ? undefined : `1px solid ${Colors.Border.Neutral.Default}`,
                        }}
                      >
                        {masked}
                      </div>
                    );
                  })}
                </div>
              )}
            </Flex>
          )}
          <div style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 1fr)", columnGap: 12, rowGap: 6 }}>
            {!isNewDetail && kvKey("Affected users")}
            {!isNewDetail && kvValue(row.affectedUsers.map(maskEmail).join(", ") || "—")}
            {row.hasActualCost && (
              <>
                {kvKey("Billed GiB (actual)")}
                {kvValue(formatGiB(row.actualBilledGiB))}
              </>
            )}
            {kvKey(
              <>
                Actual asset cost
                <InfoTooltip text={ACTUAL_ASSET_COST_EXPLANATION} />
              </>
            )}
            {kvValue(
              row.hasActualCost ? (
                <>
                  {formatUsd(row.actualAssetCostUsd)}
                  {row.costIncomplete && (
                    <div>
                      <Strong>Incomplete</Strong> — some real billing queries for this asset failed even after retry;
                      this figure is a genuine undercount, not the complete real cost.
                    </div>
                  )}
                </>
              ) : (
                "— (no billed query cost measured for this asset in the selected window)"
              )
            )}
            {/* New view: hide the summed per-finding cost (can double count, not billing-backed) */}
            {!isNewDetail && (
              <>
                {kvKey(
                  <>
                    Recommendation-associated cost
                    <InfoTooltip text={RECOMMENDATION_ASSOCIATED_COST_EXPLANATION} />
                  </>
                )}
                {kvValue(formatUsd(row.recommendationAssociatedCostUsd))}
              </>
            )}
          </div>
        </Flex>

        {isZeroFinding && !censusState && (
          <Flex flexDirection="column" gap={6}>
            <SectionHeading>Why this asset is listed</SectionHeading>
            <div>{zeroFindingListedReason(row)}</div>
          </Flex>
        )}

        {row.assetType === "Davis Anomaly Detector" && (
          <Flex flexDirection="column" gap={6}>
            <SectionHeading>Context</SectionHeading>
            <Strong>Detector-level optimisation</Strong>
            {clubbedMemberText(row) && <div>{clubbedMemberText(row)}</div>}
            <div>
              These findings come from Davis Anomaly Detector query activity. Detector configuration and optimisation
              is handled by the dedicated Anomaly Detector Optimiser app.
            </div>
            <a href={buildAnomalyOptimiserAppLink()} target="_blank" rel="noopener noreferrer">
              Open Anomaly Detector Optimiser ↗
            </a>
          </Flex>
        )}

        {row.assetType === "Workflow" && (
          <Flex flexDirection="column" gap={6}>
            <SectionHeading>Context</SectionHeading>
            <Strong>Workflow context</Strong>
            <div>{clubbedMemberText(row) ?? "The number of workflows behind this asset could not be loaded."}</div>
            <div>
              A general-purpose Workflows app URL could not be built without guessing a tenant-specific path this app
              has not independently confirmed — omitted rather than assumed.
            </div>
          </Flex>
        )}

        {isZeroFinding && !censusState && (
          <Flex flexDirection="column" gap={6}>
            <SectionHeading>Query evidence</SectionHeading>
            {zeroFindingEvidence}
          </Flex>
        )}
      </Flex>
    </div>
  );

  // ---- Evidence tab ---------------------------------------------------------------

  // Same label logic as AssetWorkspaceDetailPanel (Q13: reads the server-computed
  // queryEvidencePatternsTruncated/effortPatternCount, never the capped list's length).
  const patternsLabel = row.queryEvidencePatternsTruncated
    ? `Flagged query patterns (showing 10 of ${row.effortPatternCount}, cost-sorted)`
    : `Flagged query patterns (${patterns.length}, cost-sorted)`;
  // Original indexes are kept so "Pattern N" stays the same with or without a filter.
  const visiblePatterns = patterns
    .map((pattern, index) => ({ pattern, index }))
    .filter(({ pattern }) => !filterType || patternHasType(pattern, filterType));
  // Q19-0b — every shown pattern already carries the filtered type, so "show all"
  // would reveal nothing.
  const allPatternsMatch = patterns.length > 0 && visiblePatterns.length === patterns.length;

  const tileLine = (pattern: QueryEvidencePattern): React.ReactNode => {
    const { status, tiles } = pattern.tileMatch;
    const tileChips = tiles.map((tile, i) => (
      <React.Fragment key={tile.tileNumber}>
        {i > 0 && " or "}
        <span style={TILE_CHIP_STYLE}>Tile #{tile.tileNumber}</span>
      </React.Fragment>
    ));
    if (status === "resolved" && tiles.length > 0) {
      return (
        <div>
          Runs in {tileChips}
          {tiles.length >= 2 && <span style={SUBDUED_STYLE}> same DQL in each, can't tell which</span>}
        </div>
      );
    }
    if (status === "probable_variable_match" && tiles.length > 0) {
      const variables = Array.from(new Set(tiles.flatMap((tile) => tile.variables ?? [])));
      return (
        <div>
          Likely {tileChips}
          {variables.length > 0 && <span style={SUBDUED_STYLE}> uses {variables.join(", ")}</span>}
        </div>
      );
    }
    if (status === "no_matching_tile") {
      return <div style={SUBDUED_STYLE}>No tile on this dashboard has this query</div>;
    }
    if (status === "inaccessible") {
      return <div style={SUBDUED_STYLE}>Couldn't open this dashboard to check its tiles</div>;
    }
    return null;
  };

  const dqlArea = (pattern: QueryEvidencePattern): React.ReactNode => {
    const { status, tiles } = pattern.tileMatch;
    const dqlLabel = (text: string) => <span style={{ ...TYPE.smallEmphasized, ...SUBDUED_STYLE }}>{text}</span>;
    if (showTileResolution && (status === "resolved" || status === "probable_variable_match") && tiles.length > 0) {
      return (
        <Flex flexDirection="column" gap={6}>
          {tiles.map((tile) => (
            <Flex key={tile.tileNumber} flexDirection="column" gap={2}>
              {dqlLabel(
                status === "probable_variable_match"
                  ? `Tile #${tile.tileNumber} DQL (before the variable is filled in)`
                  : `Tile #${tile.tileNumber} DQL`
              )}
              <QueryBlock text={tile.queryText} />
            </Flex>
          ))}
        </Flex>
      );
    }
    return (
      <Flex flexDirection="column" gap={2}>
        {dqlLabel("Flagged pattern")}
        <QueryBlock text={pattern.patternText} />
      </Flex>
    );
  };

  const patternCard = (pattern: QueryEvidencePattern, index: number) => {
    const expanded = expandedDql.has(index);
    const focused = focusedPatternIndex === index;
    return (
      <div
        key={index}
        ref={(el) => {
          if (el) patternRefs.current.set(index, el);
          else patternRefs.current.delete(index);
        }}
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 6,
          padding: 10,
          borderRadius: 6,
          border: `1px solid ${focused ? Colors.Border.Primary.Accent : Colors.Border.Neutral.Default}`,
        }}
      >
        <Flex alignItems="center" flexWrap="wrap" gap={6}>
          <span style={{ fontWeight: TYPE.emphasisWeight, ...SUBDUED_STYLE }}>Pattern {index + 1}</span>
          {pattern.findingTypes.map((type) => (
            <span key={type} style={SMALL_CHIP_STYLE}>
              {type}
            </span>
          ))}
        </Flex>
        {showTileResolution && tileLine(pattern)}
        <div style={{ ...TYPE.small, fontVariantNumeric: "tabular-nums", ...SUBDUED_STYLE }}>
          {pattern.variantCount} {pattern.variantCount === 1 ? "finding" : "variants"} ·{" "}
          {pattern.combinedExecCount.toLocaleString("en-US")} executions · {formatUsd(pattern.combinedCostUsd)}
        </div>
        {pattern.saving && <div>Estimated saving · {formatUsd(pattern.saving.usd)}. {pattern.saving.explanation}</div>}
        {pattern.flaggedChecks.length > 0 && <div>Flagged: {pattern.flaggedChecks.join("; ")}</div>}
        {pattern.timeframeVariants.length > 0 && <div>Timeframe variants: {pattern.timeframeVariants.join(", ")}</div>}
        {pattern.costExemptReason && <div>{pattern.costExemptReason}</div>}
        <DuplicateDocumentList
          documentIds={pattern.duplicateDocumentIds ?? []}
          currentDocumentId={row.documentId}
          appType={row.appType}
        />
        {expanded && dqlArea(pattern)}
        <Flex gap={8} flexWrap="wrap">
          <Button size="condensed" onClick={() => toggleDql(index)} aria-expanded={expanded}>
            {expanded ? "Hide DQL" : "Show DQL"}
          </Button>
          <Button
            size="condensed"
            onClick={() => {
              setFocusedPatternIndex(index);
              setTab(TAB_RECOMMENDATIONS);
            }}
          >
            {text.seeRecommendation}
          </Button>
        </Flex>
      </div>
    );
  };

  const statusMix = RESOLUTION_STATUS_ORDER.filter((status) => (row.resolutionStatusMix[status] ?? 0) > 0);

  const evidenceTab = (
    <div style={TAB_FILL_STYLE}>
      {breadcrumb}
      <div style={SCROLL_BODY_STYLE}>
        <Flex flexDirection="column" gap={12}>
          {filterType && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 6,
                padding: "8px 10px",
                borderRadius: 6,
                background: Colors.Background.Container.Neutral.Default,
              }}
            >
              <div>
                <Strong>{FINDING_TYPE_LABEL[filterType]}</Strong>
                {patterns.length > 0 && (
                  <span style={SUBDUED_STYLE}>
                    {" "}
                    ·{" "}
                    {allPatternsMatch
                      ? patterns.length === 1
                        ? "The 1 pattern includes this type"
                        : `All ${patterns.length} patterns include this type`
                      : `${visiblePatterns.length} of ${patterns.length} patterns`}
                  </span>
                )}
              </div>
              <span style={{ ...TYPE.small, ...SUBDUED_STYLE }}>{FINDING_TYPE_WHY[filterType]}</span>
              {/* Q19-0b — no button when every pattern already matches: clearing the
                  filter would reveal nothing. */}
              {!allPatternsMatch && (
                <div>
                  <Button size="condensed" onClick={() => openEvidence(null)}>
                    {patterns.length > 0 ? `Show all ${patterns.length} patterns` : "Show all patterns"}
                  </Button>
                </div>
              )}
            </div>
          )}

          {patterns.length > 0 ? (
            <>
              <Strong>{patternsLabel}</Strong>
              {patterns.length === 1 && patterns[0].variantCount > 1 && (
                <div>
                  <Strong>
                    This asset's findings consolidate into one real query pattern — {patterns[0].variantCount} findings
                    are timeframe/filter variants of the same underlying query, together accounting for{" "}
                    {formatUsd(patterns[0].combinedCostUsd)} and{" "}
                    {patterns[0].combinedExecCount.toLocaleString("en-US")} executions.
                  </Strong>
                </div>
              )}
              {visiblePatterns.map(({ pattern, index }) => patternCard(pattern, index))}
              {/* Patterns are capped at 10, cost-sorted; $0-cost types (High-Refresh) can fall outside. */}
              {filterType && visiblePatterns.length === 0 && (
                <div style={SUBDUED_STYLE}>
                  None of the {patterns.length} patterns shown here include this finding type. Only the top{" "}
                  {patterns.length} by cost are listed.
                </div>
              )}
            </>
          ) : isZeroFinding ? (
            zeroFindingEvidence
          ) : (
            <div>No query text is available from this asset's contributing findings.</div>
          )}

          {showTileResolution && statusMix.length > 0 && (
            <Flex flexDirection="column" gap={6} style={{ marginTop: 8 }}>
              <SectionHeading>Where these queries run</SectionHeading>
              {statusMix.map((status) => (
                <Flex key={status} flexDirection="column" gap={0}>
                  <Flex justifyContent="space-between" gap={8}>
                    <span>{RESOLUTION_STATUS_TEXT[status].label}</span>
                    <span style={{ fontVariantNumeric: "tabular-nums" }}>{row.resolutionStatusMix[status]}</span>
                  </Flex>
                  <span style={{ ...TYPE.small, ...SUBDUED_STYLE }}>{RESOLUTION_STATUS_TEXT[status].meaning}</span>
                </Flex>
              ))}
            </Flex>
          )}
        </Flex>
      </div>
    </div>
  );

  // ---- Evidence tab, opened from Queries (R7b-2 round 2) ---------------------------

  const typeLabelsOf = (indexes: number[]): string[] => {
    const labels = new Set(indexes.flatMap((index) => patterns[index].findingTypes));
    return FINDING_TYPE_ORDER.map((type) => FINDING_TYPE_LABEL[type]).filter((label) => labels.has(label));
  };
  const visibleBilled = filterType
    ? billedEntries.filter((e) => e.patternIndexes.some((index) => patternHasType(patterns[index], filterType)))
    : billedEntries;
  const otherPatterns = patterns
    .map((pattern, index) => ({ pattern, index }))
    .filter(({ pattern, index }) => !matchedPatterns.has(index) && (!filterType || patternHasType(pattern, filterType)));

  const billedEvidenceTab = billed ? (
    <div style={TAB_FILL_STYLE}>
      {breadcrumb}
      <div style={SCROLL_BODY_STYLE}>
        <Flex flexDirection="column" gap={12}>
          {filterType && (
            <Flex alignItems="center" gap={6} flexWrap="wrap">
              <span style={{ ...SMALL_CHIP_STYLE, ...TYPE.small }}>
                {`Showing: ${FINDING_TYPE_LABEL[filterType]} · `}
                <button type="button" onClick={() => openEvidence(null)} style={LINK_BUTTON_STYLE}>
                  Clear
                </button>
              </span>
            </Flex>
          )}
          <Strong>
            {filterType
              ? `Billed queries (${visibleBilled.length} of ${billedEntries.length})`
              : `Billed queries (${billedEntries.length})`}
          </Strong>
          {visibleBilled.map(({ row: billedRow, patternIndexes }) => (
            <BilledQueryEntry
              key={billedRow.queryKey}
              ref={(el) => {
                if (el) billedRefs.current.set(billedRow.queryKey, el);
                else billedRefs.current.delete(billedRow.queryKey);
              }}
              row={billedRow}
              from={billed.from}
              to={billed.to}
              findingLabels={typeLabelsOf(patternIndexes)}
              selected={billedRow.queryKey === selectedBilledKey}
              expanded={expandedBilled.has(billedRow.queryKey)}
              onToggle={() => toggleBilled(billedRow.queryKey)}
              askAssistLabel={text.seeRecommendation}
              onAskAssist={
                patternIndexes.length > 0
                  ? () => {
                      setFocusedPatternIndex(patternIndexes[0]);
                      setTab(TAB_RECOMMENDATIONS);
                    }
                  : undefined
              }
            />
          ))}
          {visibleBilled.length === 0 && (
            <div style={SUBDUED_STYLE}>
              {filterType
                ? "No billed query of this asset in this period carries this finding."
                : "No billed queries for this asset in this period."}
            </div>
          )}
          {otherPatterns.length > 0 && (
            <Flex flexDirection="column" gap={8} style={{ marginTop: 8 }}>
              <SectionHeading>Other flagged patterns (no billed cost in this period)</SectionHeading>
              {otherPatterns.map(({ pattern, index }) => patternCard(pattern, index))}
            </Flex>
          )}
        </Flex>
      </div>
    </div>
  ) : null;

  // ---- Recommendations tab --------------------------------------------------------

  const guidanceTypes = FINDING_TYPE_ORDER.filter((type) => row.byType[type] > 0);
  const recommendationsTab = (
    <div style={TAB_FILL_STYLE}>
      {breadcrumb}
      <div style={SCROLL_BODY_STYLE}>
        <Flex flexDirection="column" gap={12}>
          {/* Q19-B — keyed by scope and timeframe so a change of focused pattern or
              window resets its state and aborts any in-flight call (a change of asset
              already remounts this whole body). */}
          <QuadrantAssistBox
            key={`${focusedPatternIndex ?? "top"}|${from}|${to}`}
            row={row}
            focusedPatternIndex={focusedPatternIndex}
            from={from}
            to={to}
          />
          {censusState ? (
            censusStateNode
          ) : row.recommendationCount === 0 ? (
            <div>No findings on this asset, so there is no guidance to show.</div>
          ) : (
            <>
              <Flex flexDirection="column" gap={6} alignItems="flex-start">
                <SectionHeading>General guidance for this asset's findings</SectionHeading>
                <span style={SMALL_CHIP_STYLE}>General guidance, not specific to these queries</span>
              </Flex>
              {guidanceTypes.map((type) => {
                const count = row.byType[type];
                const highlighted = Boolean(focusedPattern && patternHasType(focusedPattern, type));
                return (
                  <div
                    key={type}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                      padding: 10,
                      borderRadius: 6,
                      border: `1px solid ${highlighted ? Colors.Border.Primary.Accent : Colors.Border.Neutral.Default}`,
                    }}
                  >
                    <Flex justifyContent="space-between" alignItems="baseline" gap={8}>
                      <Strong>{FINDING_TYPE_LABEL[type]}</Strong>
                      <span style={{ ...TYPE.small, fontVariantNumeric: "tabular-nums", ...SUBDUED_STYLE }}>
                        {count} {count === 1 ? "finding" : "findings"}
                      </span>
                    </Flex>
                    <ul style={{ margin: 0, paddingLeft: 18 }}>
                      {FINDING_TYPE_GUIDANCE[type].map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </>
          )}
          {focusedPatternIndex !== null && (
            <div>
              <Button
                size="condensed"
                onClick={() => {
                  setTab(TAB_EVIDENCE);
                  setScrollToPattern(focusedPatternIndex);
                }}
              >
                ← Back to pattern {focusedPatternIndex + 1} in Evidence
              </Button>
            </div>
          )}
        </Flex>
      </div>
    </div>
  );

  return (
    // Fills the panel root (a flex column, PANEL_ROOT_STYLE). minHeight 0 lets it
    // shrink to the panel's height, so the header and tab bar stay put and only the
    // selected tab's own body (SCROLL_BODY_STYLE) scrolls.
    <div style={{ display: "flex", flexDirection: "column", gap: 12, flex: "1 1 0", minHeight: 0 }}>
      {header}
      <Tabs selectedIndex={tab} onChange={onTabChange} style={{ flex: "1 1 0", minHeight: 0 }}>
        <Tab title={text.details}>{detailsTab}</Tab>
        <Tab title={`Evidence (${billed ? billed.rows.length : patterns.length})`}>
          {billed ? billedEvidenceTab : evidenceTab}
        </Tab>
        <Tab title={text.recommendations}>{recommendationsTab}</Tab>
      </Tabs>
    </div>
  );
}
