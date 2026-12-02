import React, { useEffect, useMemo, useState } from "react";
import type { CachedAppFunctionResult } from "../lib/appFunctionCache";
import type { LanePhase } from "../lib/laneState";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Text } from "@dynatrace/strato-components/typography";
import { Button } from "@dynatrace/strato-components/buttons";
import { MessageContainer, ProgressCircle } from "@dynatrace/strato-components/content";
import { WindowStatus, type WindowStatusState } from "../components/shared/WindowStatus";
import type { WindowStatusAction } from "../lib/windowStatusText";
import { Select } from "@dynatrace/strato-components/forms";
import { Tab, Tabs } from "@dynatrace/strato-components/navigation";
import { InfoTooltip } from "../components/InfoTooltip";
import type { AssetWorkspaceRowWithId } from "../components/assetWorkspace/AssetWorkspaceTable";
import { QuadrantMap } from "../components/quadrant/QuadrantMap";
import type { FindingTypeKey } from "../components/quadrant/QuadrantMap";
import { AssetDetailPanel } from "../components/shared/AssetDetailPanel";
import type { AssetDetailFocus } from "../components/shared/AssetDetailPanel";
import { QuadrantSummaryCards } from "../components/quadrant/QuadrantSummaryCards";
import { QuadrantDetailEmpty } from "../components/quadrant/QuadrantDetailEmpty";
import { PatternExplorer, patternCount } from "../components/quadrant/PatternExplorer";
import { QuadrantDisclosures } from "../components/quadrant/QuadrantDisclosures";
import { QuadrantTable } from "../components/quadrant/QuadrantTable";
import { formatUsd } from "../lib/format";
import { describeFunctionFailure } from "../lib/functionFailure";
import { quadrantViewState } from "../lib/quadrantViewState";
import { useTabTitle } from "../lib/newViewTabs";
import { useDocumentAccess } from "../lib/documentAccess";
import { documentIdsOf } from "../lib/privateAssetLabel";
import {
  DEFAULT_QUADRANT_SHOWN_LIMIT,
  QUADRANT_SHOWN_OPTIONS,
  selectShownQuadrantRows,
} from "../lib/quadrantShown";
import type { QuadrantShownLimit } from "../lib/quadrantShown";
import type { AssetWorkspaceSummaryResult, QuadrantLabel, QuadrantMetadata } from "../types/assetWorkspace";
import "./Quadrant.css";

export interface QuadrantProps {
  /** Q13e, Step 2 — lifted to App.tsx (the common ancestor of this tab and Asset
   * Workspace, rule #57) and passed down, replacing this component's own
   * `useAppFunction` call. Real, measured root cause this fixes: Strato's `Tabs`
   * fully unmounts a non-selected tab's panel (confirmed by reading the installed
   * `Tabs.js` — only `keepMounted` or the selected index renders at all), and
   * `useAppFunction` has no cross-component cache of its own (confirmed by reading
   * `@dynatrace-sdk/react-hooks`' own source — a bare `useAsyncAbortable` call per
   * hook instance). So switching from Asset Workspace to this tab on the SAME
   * window was re-running the entire ~9-19s full census from scratch every time,
   * even though Asset Workspace had just fetched the identical data. One shared
   * fetch, one in-memory result, both tabs read it. */
  summaryResult: CachedAppFunctionResult<AssetWorkspaceSummaryResult>;
  /** Where the automatic summary load stands (App.tsx, useSummaryLanes). The failure messages show only for
   * "failed"; without it they show whenever the result says so. */
  loadPhase?: LanePhase;
  /** The one status line for the automatic load (built in App.tsx from useSummaryLanes); none when absent. */
  windowStatus?: WindowStatusState | null;
  /** The status line's one button ("Show <window>" when a longer window is ready): shows the offered window. */
  onWindowStatusAction?: (action: WindowStatusAction, id?: string) => void;
  /** Called when the details panel opens (true) or closes (false), so a longer window does not replace the one on
   * screen while the user is reading an asset. */
  onBusyChange?: (busy: boolean) => void;
  /** R6 — "classic" (default): the classic Quadrant tab, unchanged. "prioritise": the new
   * view's Prioritise tab — the same map, cards, Top N and "not plotted" disclosure, with
   * no Map/List tabs (U5) and a link to the Queries tab instead, and the shared
   * details panel's new titles. Data, scoring and layout logic are shared, not copied. */
  view?: "classic" | "prioritise";
}

const ALL_TYPES = "__all__";
const QUADRANT_LABELS: QuadrantLabel[] = ["act_now", "quick_win", "plan_and_fund", "deprioritise"];

const TAB_FILL_STYLE: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  minHeight: 0,
  height: "100%",
};

/** Keys pressed here keep their own meaning (typing, closing a dropdown), so Escape
 * there never closes the details panel. */
const ESCAPE_EXEMPT_SELECTOR =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"], [role="searchbox"], [role="combobox"], [role="listbox"], [role="menu"]';

function isEscapeExemptTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(ESCAPE_EXEMPT_SELECTOR) !== null;
}

const INTRO_TEXT =
  "Which expensive things are cheap to fix, and which need planning? Each mark is one asset — cost on the vertical axis, effort to fix on the horizontal axis. Act Now (top right) is high cost, low effort.";

// Quadrant Build Plan Q13 — a new tab, no existing tab removed or changed. Reads only
// the full `assetWorkspaceSummary` response (never the fast path — Q12's own
// `insufficient_population` state on that path is structural, since it never carries
// real cost data, so this tab treats it as still loading rather than a real result).
// Never recomputes quadrant membership, axis means or ranges — every number plotted or
// shown in a card comes directly from the backend's own `quadrant` field (Q19-0b: with
// an asset-type filter, the cards sum those backend labels over that type's rows).
export const Quadrant = ({ summaryResult: full, view = "classic", loadPhase, windowStatus, onWindowStatusAction, onBusyChange }: QuadrantProps) => {
  const isPrioritise = view === "prioritise";
  // The Queries page's tab title ("Explore"), for the link label.
  const queriesTitle = useTabTitle("queries");
  // The new view's Prioritise page (tab "Overview") styles its summary cards like the
  // Trend Analysis KPI cards and draws larger bubbles; the classic Quadrant tab is unchanged.
  const [limit, setLimit] = useState<QuadrantShownLimit>(DEFAULT_QUADRANT_SHOWN_LIMIT);
  // Q19-0b — a view filter only: it narrows which marks/rows are shown and what the
  // cards sum, never the population the axes, means or quadrants are derived from.
  const [assetTypeFilter, setAssetTypeFilter] = useState<string>(ALL_TYPES);
  const [tabIndex, setTabIndex] = useState(0);
  const [activeRow, setActiveRow] = useState<AssetWorkspaceRowWithId | null>(null);
  // Q18-C — the detail panel's controlled navigation request (the map's "Top finding"
  // link). Cleared on any ordinary selection, so a stale request never re-applies when
  // that asset is selected again later.
  const [detailFocus, setDetailFocus] = useState<AssetDetailFocus | null>(null);

  // Selecting the already-selected asset again deselects it.
  const toggleActiveRow = (row: AssetWorkspaceRowWithId | null) => {
    setDetailFocus(null);
    setActiveRow((prev) => (row && prev?.id !== row.id ? row : null));
  };

  // Selects the asset (never toggles it off) and opens the panel's Evidence tab
  // filtered to that finding type.
  const openFindingType = (rowId: string, findingType: FindingTypeKey) => {
    const target = displayedRows.find((row) => row.id === rowId);
    if (!target) return;
    setActiveRow((prev) => (prev?.id === target.id ? prev : target));
    setDetailFocus({ rowId, findingType, nonce: Date.now() });
  };

  const rowsWithId = useMemo<AssetWorkspaceRowWithId[]>(
    () => (full.data?.rows ?? []).map((row) => ({ ...row, id: row.documentId || `not-attributable:${row.sourceContext}` })),
    [full.data]
  );

  const eligibleRows = useMemo(() => rowsWithId.filter((row) => row.quadrant !== null), [rowsWithId]);

  // Private label (Prioritise only): access to every document asset of the response, asked
  // once the census has loaded (non-blocking). Classic passes nothing on: labels unchanged.
  const documentIds = useMemo(() => documentIdsOf(rowsWithId), [rowsWithId]);
  const labelAnswers = useDocumentAccess(documentIds, isPrioritise);
  const documentLabels = isPrioritise ? labelAnswers : undefined;

  // Distinct asset types among the mapped rows, most frequent first.
  const assetTypeOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of eligibleRows) counts.set(row.assetType, (counts.get(row.assetType) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([type, count]) => ({ type, count }));
  }, [eligibleRows]);

  // A type that is no longer present (new data) falls back to all types.
  const activeType =
    assetTypeFilter !== ALL_TYPES && assetTypeOptions.some((o) => o.type === assetTypeFilter)
      ? assetTypeFilter
      : ALL_TYPES;

  const typeRows = useMemo(
    () => (activeType === ALL_TYPES ? eligibleRows : eligibleRows.filter((row) => row.assetType === activeType)),
    [eligibleRows, activeType]
  );

  // Top N per quadrant (after the type filter), not a global Top N: a global cut filled
  // with high-cost assets and left Quick Win and Deprioritise empty on the map. The map
  // and the List tab share this set; the cards and the mapped line do not use it.
  const displayedRows = useMemo(() => selectShownQuadrantRows(typeRows, limit), [typeRows, limit]);

  // The Pattern Explorer lists the shown assets that have a finding: the same set as the map, so the type filter
  // and Top N apply to both tabs.
  const patternAssetCount = useMemo(() => displayedRows.filter((row) => patternCount(row) > 0).length, [displayedRows]);

  // Q19-0b — when a type filter or Top N change drops the selected asset from view,
  // close its panel rather than leave it describing an asset that isn't shown.
  useEffect(() => {
    if (activeRow && activeRow.quadrant !== null && !displayedRows.some((row) => row.id === activeRow.id)) {
      setDetailFocus(null);
      setActiveRow(null);
    }
  }, [displayedRows, activeRow]);

  // Q19-0b — with a type selected, the cards sum the backend-assigned quadrant of each
  // row of that type (labels never recomputed); with all types, the backend's counts.
  const typeCounts = useMemo<QuadrantMetadata["counts"] | null>(() => {
    if (activeType === ALL_TYPES) return null;
    const counts = Object.fromEntries(
      QUADRANT_LABELS.map((label) => [label, { count: 0, costUsd: 0 }])
    ) as QuadrantMetadata["counts"];
    for (const row of typeRows) {
      if (row.quadrant === null) continue;
      counts[row.quadrant].count += 1;
      counts[row.quadrant].costUsd += row.actualAssetCostUsd;
    }
    return counts;
  }, [activeType, typeRows]);
  const typeCostUsd = typeRows.reduce((sum, row) => sum + row.actualAssetCostUsd, 0);

  const quadrantMeta = full.data?.quadrant;
  const isDegenerate =
    quadrantMeta &&
    (quadrantMeta.populationStatus === "insufficient_population" ||
      quadrantMeta.exposureAxis.status === "degenerate_zero_variance" ||
      quadrantMeta.effortAxis.status === "degenerate_zero_variance");

  const periodLabel = quadrantMeta
    ? `${new Date(quadrantMeta.cohort.from).toLocaleDateString()} to ${new Date(quadrantMeta.cohort.to).toLocaleDateString()}`
    : "";
  // Prioritise: every asset with billed cost is on the map, so the line is just the period.
  const cohortLabel = quadrantMeta
    ? isPrioritise
      ? periodLabel
      : `${quadrantMeta.cohort.scopeLabel} · ${periodLabel}`
    : "";

  const filterControls = (
              <Flex alignItems="center" gap={8}>
                {assetTypeOptions.length > 1 && (
                  <Select<string>
                    aria-label="Asset type"
                    value={activeType}
                    onChange={(value) => {
                      if (value !== null) setAssetTypeFilter(value);
                    }}
                  >
                    <Select.Content>
                      <Select.Option value={ALL_TYPES}>All types</Select.Option>
                      {assetTypeOptions.map(({ type, count }) => (
                        <Select.Option key={type} value={type}>
                          {type} ({count})
                        </Select.Option>
                      ))}
                    </Select.Content>
                  </Select>
                )}
                <Select<QuadrantShownLimit>
                  aria-label="Assets shown"
                  value={limit}
                  onChange={(value) => {
                    if (value !== null) setLimit(value);
                  }}
                >
                  <Select.Content>
                    {QUADRANT_SHOWN_OPTIONS.map((n) => (
                      <Select.Option key={n} value={n}>
                        Top {n} per quadrant
                      </Select.Option>
                    ))}
                    <Select.Option value="all">All</Select.Option>
                  </Select.Content>
                </Select>
              </Flex>
  );

  const viewState = quadrantViewState({
    hasError: Boolean(full.error),
    hasData: Boolean(full.data && quadrantMeta),
    incomplete: Boolean(full.data?.incomplete),
    degenerate: Boolean(isDegenerate),
  });
  const isSuccess = viewState === "ready";
  const showFailure = loadPhase === undefined || loadPhase === "failed";
  const loadFailure = full.error && showFailure ? describeFunctionFailure(full.error, "the Quadrant") : null;

  const closeDetails = () => {
    setDetailFocus(null);
    setActiveRow(null);
  };

  // Q19-0a — Escape closes the details panel. Not while the map's click card is open:
  // the map's own Escape handler (QuadrantMap) closes that card by deselecting the
  // same asset, which also closes this panel, and running both would re-select it
  // (the map deselects through the toggling `toggleActiveRow`). The card is open
  // exactly when the Map tab is showing and the selected asset is one of its marks.
  const panelOpen = isSuccess && activeRow !== null;
  const mapCardOpen = panelOpen && tabIndex === 0 && displayedRows.some((row) => row.id === activeRow?.id);
  useEffect(() => {
    if (!panelOpen || mapCardOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isEscapeExemptTarget(e.target)) return;
      setDetailFocus(null);
      setActiveRow(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [panelOpen, mapCardOpen]);

  // Tell the owner while the details panel is open (and that it closed when this page goes away).
  useEffect(() => {
    onBusyChange?.(panelOpen);
  }, [panelOpen, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  // The type note sits on this line, never on the map's cohort line, so the plot's
  // height never depends on the filter. Q20-B (D2): "of $Y" is the window's billed query
  // cost — the Attribution tab's "Actual billed cost by service and app" total; the part
  // not plotted is listed under the map (QuadrantDisclosures).
  const coverage = quadrantMeta?.coverage;
  const mappedUsd = quadrantMeta ? (activeType === ALL_TYPES ? quadrantMeta.eligibleTotalCostUsd : typeCostUsd) : 0;
  const mappedLine = coverage
    ? `Mapped ${formatUsd(mappedUsd)} ${
        coverage.status === "ok" ? `of ${formatUsd(coverage.billedTotalUsd)} billed query cost` : "billed query cost · total unavailable"
      }${activeType !== ALL_TYPES ? ` · ${activeType} only, quadrants vs all types` : ""}`
    : "";

  return (
    // Q19-0a — fills the shell's bounded tab panel (Quadrant.css); no JS height
    // measurement. On success the workspace grid below is the whole page.
    // quadrant-page--new matches .new-overview's padding (no Flex padding prop on
    // Prioritise, so the class wins).
    <Flex
      className={isPrioritise ? "quadrant-page quadrant-page--new" : "quadrant-page"}
      flexDirection="column"
      gap={isSuccess ? 12 : 24}
      padding={isPrioritise ? undefined : 16}
    >
      <WindowStatus status={windowStatus} onAction={onWindowStatusAction} />
      {loadFailure && (
        <MessageContainer variant="critical">
          <MessageContainer.Title>{loadFailure.title}</MessageContainer.Title>
          <MessageContainer.Description>{loadFailure.description}</MessageContainer.Description>
          <MessageContainer.Actions>
            <Button onClick={() => void full.refetch()}>Retry</Button>
          </MessageContainer.Actions>
        </MessageContainer>
      )}

      {/* Step 1.2/1.3 — no chart until the full response arrives; the fast path is
          never used here, so there is nothing to treat as a "loading" result besides
          this one real request. */}
      {!full.data && !full.error && (
        <Flex flexDirection="column" alignItems="center" gap={12} padding={48}>
          <ProgressCircle />
          <Text>Calculating cost…</Text>
        </Flex>
      )}

      {viewState === "incomplete" && showFailure && full.data && (
        <MessageContainer variant="warning">
          <MessageContainer.Title>Pricing could not be completed for this window</MessageContainer.Title>
          <MessageContainer.Description>
            {full.data.failedQueryCount} of {full.data.totalQueryCount} steps could not be read after a retry
            {full.data.incompleteIdentities.length > 0 ? ` (${full.data.incompleteIdentities.join(", ")})` : ""}, so
            there is not enough cost data to draw the map. This is not a property of your data: a retry usually
            succeeds, and a shorter timeframe is lighter to read.
          </MessageContainer.Description>
          <MessageContainer.Actions>
            <Button onClick={() => void full.refetch()} disabled={full.isLoading}>
              {full.isLoading ? "Retrying…" : "Retry"}
            </Button>
          </MessageContainer.Actions>
        </MessageContainer>
      )}

      {viewState === "degenerate" && (
        <MessageContainer variant="neutral">
          <MessageContainer.Title>Not enough variation to show a map</MessageContainer.Title>
          <MessageContainer.Description>
            There aren't enough assets, or their cost/effort values are too similar,
            to meaningfully separate them on a map for the selected window.{" "}
            {/* Bug #14 — the new view has no Asset Workspace tab. */}
            {isPrioritise ? `See ${queriesTitle} for every billed query, by asset.` : "See Asset Workspace for the full list."}
          </MessageContainer.Description>
        </MessageContainer>
      )}

      {isSuccess && quadrantMeta && (
        // Q19-0c — the whole page is the grid (same structure as DetailWorkspace):
        // the left column holds the cards, the mapped row, Map/List and the
        // disclosures and scrolls itself; the details pane spans the page's full
        // height on the right (a slide-over below 1080px wide).
        <div
          className={`quadrant-workspace${activeRow || isPrioritise ? " quadrant-workspace--with-detail" : ""}${
            !activeRow && isPrioritise ? " quadrant-workspace--empty-detail" : ""
          }`}
        >
          <div className="quadrant-main">
            {/* KPI-card look on Prioritise only. */}
            <QuadrantSummaryCards
              counts={typeCounts ?? quadrantMeta.counts}
              variant={isPrioritise ? "kpi" : "default"}
            />

            {/* One line at every width (ellipsis, full text on hover), so the map below
                never moves when the filter changes this text. */}
            {!isPrioritise && (
            <Flex justifyContent="space-between" alignItems="center" gap={8}>
              <Flex alignItems="center" gap={4} style={{ flex: "1 1 0", minWidth: 0 }}>
                <Text
                  title={mappedLine}
                  style={{ minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
                >
                  {mappedLine}
                </Text>
                <InfoTooltip text={INTRO_TEXT} />
              </Flex>
              {!isPrioritise && filterControls}
            </Flex>
            )}

            {/* R6 — Prioritise: the map alone (no Map/List tabs, U5), with the same
                floor plot height as the classic Map tab (Quadrant.css). */}
            {isPrioritise && (
              <div className="quadrant-view">
                <Tabs
                  className="quadrant-view-tabs"
                  selectedIndex={tabIndex}
                  onChange={setTabIndex}
                  panelOverflow="scroll-y"
                >
                  <Tab title="Act-First Map">
                    <div style={TAB_FILL_STYLE}>
                      <QuadrantMap
                        rows={displayedRows}
                        fullEligibleRows={eligibleRows}
                        exposureAxis={quadrantMeta.exposureAxis}
                        effortAxis={quadrantMeta.effortAxis}
                        cohortLabel={cohortLabel}
                        selectedId={activeRow?.id ?? null}
                        onSelectRow={toggleActiveRow}
                        fillHeight
                        onOpenFindingType={openFindingType}
                        hideClickCard
                        // Larger bubbles on Prioritise only.
                        bubbleScale="large"
                        documentLabels={documentLabels}
                      />
                    </div>
                  </Tab>
                  <Tab title={`Pattern Explorer (${patternAssetCount})`}>
                    <div style={TAB_FILL_STYLE}>
                      <PatternExplorer
                        rows={displayedRows}
                        activeRowId={activeRow?.id ?? null}
                        onActiveRowChange={toggleActiveRow}
                        documentLabels={documentLabels}
                        fullHeight
                      />
                    </div>
                  </Tab>
                </Tabs>
                {/* Filters share the tab strip's row instead of taking a row of their own. */}
                <div className="quadrant-toolbar">{filterControls}</div>
              </div>
            )}
            {/* Map/List keeps a floor height (Quadrant.css) so the map never squashes;
                the hint sits on its tab strip's row. */}
            {!isPrioritise && (
            <div className="quadrant-view">
              {/* panelOverflow scroll-y: if the cohort line wraps at the map's floor
                  height, the map scrolls inside its tab instead of being clipped. */}
              <Tabs
                className="quadrant-view-tabs"
                selectedIndex={tabIndex}
                onChange={setTabIndex}
                panelOverflow="scroll-y"
              >
                <Tab title="Map">
                  <div style={TAB_FILL_STYLE}>
                    <QuadrantMap
                      rows={displayedRows}
                      fullEligibleRows={eligibleRows}
                      exposureAxis={quadrantMeta.exposureAxis}
                      effortAxis={quadrantMeta.effortAxis}
                      cohortLabel={cohortLabel}
                      selectedId={activeRow?.id ?? null}
                      onSelectRow={toggleActiveRow}
                      fillHeight
                      onOpenFindingType={openFindingType}
                    />
                  </div>
                </Tab>
                {/* Companion list — the same rows as the map, reachable without a mouse. */}
                <Tab title={`List (${displayedRows.length})`}>
                  <div style={TAB_FILL_STYLE}>
                    <QuadrantTable
                      rows={displayedRows}
                      activeRowId={activeRow?.id ?? null}
                      onActiveRowChange={toggleActiveRow}
                      fullHeight
                    />
                  </div>
                </Tab>
              </Tabs>
              {!activeRow && <div className="quadrant-selection-hint">Select a bubble or a row to see its details.</div>}
            </div>
            )}

            {!isPrioritise && (
              <QuadrantDisclosures
                excluded={quadrantMeta.excluded}
                coverage={quadrantMeta.coverage}
                assetRows={rowsWithId}
                activeRowId={activeRow?.id ?? null}
                onSelectRow={toggleActiveRow}
                documentLabels={documentLabels}
              />
            )}
          </div>

          {!activeRow && isPrioritise && (
            <div className="quadrant-detail-pane">
              <QuadrantDetailEmpty />
            </div>
          )}
          {activeRow && (
            <div className="quadrant-detail-pane">
              <AssetDetailPanel
                variant={isPrioritise ? "new" : "classic"}
                row={activeRow}
                onClose={closeDetails}
                focus={detailFocus}
                from={quadrantMeta.cohort.from}
                to={quadrantMeta.cohort.to}
                documentLabels={documentLabels}
              />
            </div>
          )}
        </div>
      )}
    </Flex>
  );
};
