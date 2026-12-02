import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useCachedAppFunction, type CachedAppFunctionResult } from "../lib/appFunctionCache";
import { Heading, Paragraph, Strong, Text } from "@dynatrace/strato-components/typography";
import { MessageContainer, Skeleton } from "@dynatrace/strato-components/content";
import { Button } from "@dynatrace/strato-components/buttons";
import { FilterField } from "@dynatrace/strato-components/filters";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { DetailWorkspace } from "../components/shared/DetailWorkspace";
import { AssetDetailPanel } from "../components/shared/AssetDetailPanel";
import { allocateQuerySavings } from "../lib/querySavings";
import { QueriesFacetPanel } from "../components/queries/QueriesFacetPanel";
import { formatBilledGiB, QueriesTable } from "../components/queries/QueriesTable";
import { formatUsd, maskEmail } from "../lib/format";
import { describeFunctionFailure } from "../lib/functionFailure";
import { WindowStatus, type WindowStatusState } from "../components/shared/WindowStatus";
import type { WindowStatusAction } from "../lib/windowStatusText";
import { interimWindowOf } from "../lib/interimLoad";
import { spanLabel } from "../lib/windowSlices";
import { UPGRADE_NOTICE_MS, swapDecision } from "../lib/laneState";
import {
  allFacetValues,
  applyFilters,
  assetRowForQuery,
  buildFilterValidatorMap,
  buildQueryItems,
  buildSummaryIndex,
  cleanSelection,
  FACETS,
  facetOptions,
  filterTreeToSelection,
  hasActiveFilter,
  selectionForAttribution,
  selectionToFilterText,
  sumsOf,
  toggleValue,
  type FacetKey,
  type FacetOption,
  type FacetSelection,
} from "../lib/queriesModel";
import type { AssetWorkspaceSummaryResult } from "../types/assetWorkspace";
import type { QueriesBilledResult } from "../types/queriesBilled";
import { tabTitle } from "../lib/newViewTabs";
import { useDocumentAccess } from "../lib/documentAccess";
import { assetDisplayLabel, assetDisplayTitle, documentIdsOf } from "../lib/privateAssetLabel";
import "./Queries.css";

/** A link from another tab into Queries: Overview Top users (the user facet) or Top apps
 * (its Attribution label → the asset type or App asset facet). */
export type QueriesLink = { kind: "user"; userEmail: string } | { kind: "app"; attribution: string };
/** A link, applied once when Queries opens (then consumed); the nonce tells two clicks apart. */
export type QueriesRequest = QueriesLink & { nonce: number };

export interface QueriesProps {
  timeframe: { from: string; to: string };
  /** The shared `assetWorkspaceSummary` (App.tsx): the census asset rows the details panel
   * opens (findings, patterns, quadrant) when it has the clicked query's asset. R10: App.tsx
   * requests it only while `onCensusWanted(true)` (a panel is open), or serves it from the
   * session cache; the list itself never waits for it. */
  summaryResult: CachedAppFunctionResult<AssetWorkspaceSummaryResult>;
  /** R10 (Explore load): reports whether this page needs the census now (a details panel is
   * open), so App.tsx fetches it on demand instead of beside `queriesBilled` on load. */
  onCensusWanted: (wanted: boolean) => void;
  request: QueriesRequest | null;
  onConsumeRequest: () => void;
  /** The window of the rows on screen: the last 7 days while a longer window loads (its interim result), then the
   * requested window (when that is only offered, after the user's click); null while nothing is shown, and when this
   * page unmounts. */
  onShownWindowChange?: (window: { from: string; to: string } | null) => void;
}

type BilledInterim = NonNullable<CachedAppFunctionResult<QueriesBilledResult>["interim"]>;

/** The interim-to-requested swap for one requested window (laneState.ts swapDecision): when the requested window comes
 * in long after the interim went on screen, the interim stays and the status line offers the requested window. */
interface InterimSwap {
  /** The requested window this belongs to. */
  key: string;
  /** The interim result that went on screen, and when (epoch ms). */
  interim: BilledInterim | null;
  shownAtMs: number | null;
  /** The requested window's result seen last. */
  full: QueriesBilledResult | null;
  /** The requested window is in but only offered: the interim stays on screen until the click. */
  offered: boolean;
  /** The user chose to keep the interim: the requested window, if it still comes in, is offered, never swapped in. */
  stopped: boolean;
}

const freshInterimSwap = (key: string): InterimSwap => ({ key, interim: null, shownAtMs: null, full: null, offered: false, stopped: false });

const SUBDUED: React.CSSProperties = { color: Colors.Text.Neutral.Subdued };
const UNSUPPORTED_FILTER_MESSAGE =
  "This filter can't be shown in the facets: use = or in (…) per key, each key once, joined by AND. No filter was applied.";

function selectionForUser(userEmail: string): FacetSelection {
  return { user: [maskEmail(userEmail)] };
}

function SummaryTile({ label, value, loading }: { label: string; value: string; loading: boolean }) {
  return (
    <div className="queries-summary__tile">
      <Text textStyle="small" style={SUBDUED}>
        {label}
      </Text>
      {loading ? <Skeleton width={120} height={20} /> : <Strong className="queries-summary__value">{value}</Strong>}
    </div>
  );
}

/** R7b-2 — the new Queries tab: one table of every billed query in scope (billed cost only,
 * api/queriesBilled), narrowed by a left facet panel and a "Type to filter" field kept in
 * sync with it. A row opens the shared details panel for its asset on Evidence, which lists
 * the asset's billed queries (full DQL from api/queryTextByKey on expand) with the clicked
 * one pinned first; the facet panel is hidden while the panel is open. */
export const Queries = ({ timeframe, summaryResult: summary, onCensusWanted, request, onConsumeRequest, onShownWindowChange }: QueriesProps) => {
  const [selection, setSelection] = useState<FacetSelection>(() =>
    request?.kind === "user" ? selectionForUser(request.userEmail) : {}
  );
  const [search, setSearch] = useState("");
  const [filterValue, setFilterValue] = useState(() => selectionToFilterText(request?.kind === "user" ? selectionForUser(request.userEmail) : {}));
  const [filterMessage, setFilterMessage] = useState<string | null>(null);
  // Overview → Top apps: resolved to a facet once the rows are in (an App asset's name).
  const [pendingAttribution, setPendingAttribution] = useState<string | null>(() =>
    request?.kind === "app" ? request.attribution : null
  );
  const [activeId, setActiveId] = useState<string | null>(null);

  const billed = useCachedAppFunction<QueriesBilledResult>({ name: "queriesBilled", data: timeframe });
  const billedFailure = billed.error ? describeFunctionFailure(billed.error, "the billed queries") : null;
  // When the interim went on screen and whether the requested window replaces it by itself or is offered: decided
  // during render (React's "adjust state while rendering"), so the requested rows are never painted before the
  // decision. A cached result (no interim on screen) is simply shown.
  const swapKey = `${timeframe.from}|${timeframe.to}`;
  const [swapState, setSwapState] = useState<InterimSwap>(() => freshInterimSwap(swapKey));
  let swap = swapState.key === swapKey ? swapState : freshInterimSwap(swapKey);
  if (billed.interim && !billed.data && billed.interim !== swap.interim) {
    swap = { ...swap, interim: billed.interim, shownAtMs: swap.shownAtMs ?? Date.now() };
  }
  if (billed.data && billed.data !== swap.full) {
    const offered =
      swap.full === null
        ? swap.interim !== null && swap.shownAtMs !== null && (swap.stopped || swapDecision({ shownSinceMs: swap.shownAtMs, readyAtMs: Date.now() }) === "ask")
        : swap.offered;
    swap = { ...swap, full: billed.data, offered };
  }
  if (swap !== swapState) setSwapState(swap);
  const offering = swap.offered && swap.interim !== null && !!billed.data;
  const showRequested = () => setSwapState((s) => ({ ...s, offered: false }));
  const setStopped = (stopped: boolean) => setSwapState((s) => ({ ...s, stopped }));
  // What is on screen: the requested window once it is in (unless it is only offered); before that, the last 7 days
  // (a complete, exact result for that window) while a longer window loads. Rows keep their keys across the
  // replacement, so filters, the selection and an open details panel carry over.
  const interimOnScreen = offering ? swap.interim ?? undefined : billed.data ? undefined : billed.interim;
  const shownData = interimOnScreen ? interimOnScreen.data : billed.data;
  const shownFrom = interimOnScreen ? interimOnScreen.window.from : billed.data ? timeframe.from : undefined;
  const shownTo = interimOnScreen ? interimOnScreen.window.to : billed.data ? timeframe.to : undefined;
  const shownWindow = useMemo(
    () => (shownFrom !== undefined && shownTo !== undefined ? { from: shownFrom, to: shownTo } : null),
    [shownFrom, shownTo]
  );
  // Reported before paint, so the timeframe control and the rows change in the same frame.
  useLayoutEffect(() => {
    onShownWindowChange?.(shownWindow);
  }, [shownWindow, onShownWindowChange]);
  useEffect(() => () => onShownWindowChange?.(null), [onShownWindowChange]);
  const items = useMemo(() => buildQueryItems(shownData?.rows ?? []), [shownData]);
  const shown = useMemo(() => applyFilters(items, selection, search), [items, selection, search]);
  const filtered = hasActiveFilter(selection, search);

  // Private label: access to the documents of the loaded rows, asked after they load
  // (non-blocking). Display only (table, Asset facet text, CSV, panel header); every filter
  // still matches the asset id.
  const documentIds = useMemo(() => documentIdsOf(items), [items]);
  const documentLabels = useDocumentAccess(documentIds);
  const assetValueLabels = useMemo(() => {
    const out = new Map<string, { label: string; title: string }>();
    for (const item of items) {
      const title = assetDisplayTitle(item, documentLabels);
      if (title) out.set(item.assetName, { label: assetDisplayLabel(item, item.assetName, documentLabels), title });
    }
    return out;
  }, [items, documentLabels]);

  const options = useMemo(() => {
    const out = {} as Record<FacetKey, FacetOption[]>;
    for (const key of FACETS) out[key] = facetOptions(items, selection, search, key);
    return out;
  }, [items, selection, search]);

  // The field's keys and values, from the data only (never the selection), applied one task
  // later than it changes (bug #15, L19): when FilterField gets a different validator map it
  // re-reports its CURRENT text through onChange in a microtask, so a new map in the same
  // render as a programmatic value change put the old text back.
  const nextValidatorMap = useMemo(() => buildFilterValidatorMap(allFacetValues(items)), [items]);
  const [validatorMap, setValidatorMap] = useState(nextValidatorMap);
  useEffect(() => {
    const timer = window.setTimeout(() => setValidatorMap(nextValidatorMap), 0);
    return () => window.clearTimeout(timer);
  }, [nextValidatorMap]);

  // One place every facet change goes through: keeps the field text in sync.
  const applyNewSelection = (next: FacetSelection) => {
    const effective = cleanSelection(next);
    setSelection(effective);
    setFilterValue(selectionToFilterText(effective));
    setFilterMessage(null);
  };

  // A link from another tab while Queries is already open (the first one is applied by the
  // initial state above).
  const appliedNonce = useRef<number | null>(request?.nonce ?? null);
  useEffect(() => {
    if (!request) return;
    if (request.nonce !== appliedNonce.current) {
      appliedNonce.current = request.nonce;
      setActiveId(null);
      setSearch("");
      if (request.kind === "user") {
        setPendingAttribution(null);
        applyNewSelection(selectionForUser(request.userEmail));
      } else {
        applyNewSelection({});
        setPendingAttribution(request.attribution);
      }
    }
    onConsumeRequest();
    // onConsumeRequest is a stable state-setter wrapper from App.tsx.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  useEffect(() => {
    if (pendingAttribution === null || !shownData) return;
    applyNewSelection(selectionForAttribution(pendingAttribution, items));
    setPendingAttribution(null);
  }, [pendingAttribution, shownData, items]);

  const activeItem = useMemo(() => (activeId ? shown.find((i) => i.id === activeId) ?? null : null), [activeId, shown]);
  // Close the panel when its row is filtered out of view (or the window changed).
  useEffect(() => {
    if (activeId && !activeItem) setActiveId(null);
  }, [activeId, activeItem]);

  // The table clears its active row whenever its rows change (Strato DataTable, in an effect of its own). When the
  // requested window replaces the interim one, that clear is ignored so an open panel stays open: its row is still
  // there (same key), and a row that is gone closes the panel through the effect above. The window covers only the
  // commit of the replacement: set before any effect runs, cleared after the table's effect (a child's) has run.
  const shownSource = interimOnScreen ? "interim" : billed.data ? "requested" : "none";
  const previousSource = useRef(shownSource);
  const keepActiveRow = useRef(false);
  useLayoutEffect(() => {
    keepActiveRow.current = previousSource.current === "interim" && shownSource === "requested";
    previousSource.current = shownSource;
  }, [shownSource]);
  useEffect(() => {
    keepActiveRow.current = false;
  }, [shownSource]);
  // "Updated to …" for a few seconds after the requested window replaced the interim one, by itself or on the click
  // (not on a plain cached load).
  const [justUpgraded, setJustUpgraded] = useState(false);
  const upgradeFrom = useRef(shownSource);
  useEffect(() => {
    const upgraded = upgradeFrom.current === "interim" && shownSource === "requested";
    upgradeFrom.current = shownSource;
    setJustUpgraded(upgraded);
    if (!upgraded) return;
    const timer = setTimeout(() => setJustUpgraded(false), UPGRADE_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [shownSource]);
  const windowLabel = (from: string, to: string) => `the last ${spanLabel(Date.parse(to) - Date.parse(from))}`;
  const requestedLabel = windowLabel(timeframe.from, timeframe.to);
  const interimLabel = billed.interim ? windowLabel(billed.interim.window.from, billed.interim.window.to) : null;
  // A long window loads its newest 7 days first, so that is the window (and the parts count) the loading line describes.
  const expectedInterim = interimWindowOf(timeframe);
  const firstStageLabel = expectedInterim ? windowLabel(expectedInterim.from, expectedInterim.to) : requestedLabel;
  // The one status line: the full window failed with the interim on screen reads as "too large" (or, when the
  // connection dropped, as unreachable), not as an error.
  // The requested window offered while the interim stays on screen reads as "ready", with its one button.
  const windowStatus: WindowStatusState | null =
    // Keeping the shorter window is final: the requested one may finish meanwhile, but it is not offered as ready.
    offering && swap.interim && swap.stopped
      ? { kind: "stopped", shown: windowLabel(swap.interim.window.from, swap.interim.window.to), target: requestedLabel }
      : offering && swap.interim
      ? { kind: "ready", shown: windowLabel(swap.interim.window.from, swap.interim.window.to), target: requestedLabel }
      : justUpgraded && billed.data
        ? { kind: "upgraded", shown: requestedLabel }
        : billed.error && interimLabel
          ? billedFailure?.unreachable
            ? { kind: "unreachable", shown: interimLabel, target: requestedLabel }
            : { kind: "tooLarge", shown: interimLabel, target: requestedLabel }
          : billed.isLoading && interimLabel && swap.stopped
            ? { kind: "stopped", shown: interimLabel, target: requestedLabel }
          : billed.isLoading && interimLabel
            ? { kind: "extending", shown: interimLabel, target: requestedLabel, progress: billed.progress }
            : billed.isLoading
              ? { kind: "loading", windows: [firstStageLabel], startedAt: billed.startedAt, progress: billed.progress }
              : null;

  const onActiveRowChange = (row: { id: string } | null) => {
    if (row === null && keepActiveRow.current) return;
    setActiveId(row?.id ?? null);
  };

  // The clicked query's asset: its billed queries for the panel's Evidence tab (R7b-2 round 2).
  const activeAssetQueries = useMemo(
    () => (activeItem ? items.filter((i) => i.assetId === activeItem.assetId) : []),
    [activeItem, items]
  );

  // R10: the census is wanted only while a details panel is open (its only reader here);
  // reset when this page unmounts. onCensusWanted is a stable state setter from App.tsx.
  const [estimatesWanted, setEstimatesWanted] = useState(false);
  const censusWanted = activeItem !== null || estimatesWanted;
  useEffect(() => {
    onCensusWanted(censusWanted);
  }, [censusWanted, onCensusWanted]);
  useEffect(() => () => onCensusWanted(false), [onCensusWanted]);

  const summaryIndex = useMemo(() => buildSummaryIndex(summary.data), [summary.data]);
  const cohort = summary.data?.quadrant?.cohort;
  const aligned = !!cohort && !!shownWindow && Date.parse(cohort.from) === Date.parse(shownWindow.from) && Date.parse(cohort.to) === Date.parse(shownWindow.to);
  const querySavings = useMemo(() => aligned ? allocateQuerySavings(items, summaryIndex) : undefined, [aligned, items, summaryIndex]);
  // R10: the census state for the open panel. Until it lands the panel shows the row built
  // from the asset's billed queries, with "Loading findings…" in Findings (Evidence works).
  // A 200 without rows (e.g. an app error envelope) counts as a failure.
  const censusFailed = summary.status === "error" || (!!summary.data && !Array.isArray(summary.data.rows));
  const censusPending = !censusFailed && !summary.data;
  const activeAssetRow = useMemo(
    () => (activeItem ? assetRowForQuery(activeItem, items, summaryIndex) : null),
    [activeItem, items, summaryIndex]
  );

  const detail =
    activeItem && activeAssetRow ? (
      <AssetDetailPanel
        variant="new"
        row={activeAssetRow}
        onClose={() => setActiveId(null)}
        from={summary.data?.quadrant.cohort.from ?? (shownWindow ?? timeframe).from}
        to={summary.data?.quadrant.cohort.to ?? (shownWindow ?? timeframe).to}
        billedQueries={{ rows: activeAssetQueries, selectedKey: activeItem.id, from: (shownWindow ?? timeframe).from, to: (shownWindow ?? timeframe).to }}
        documentLabels={documentLabels}
        censusPending={censusPending}
        censusFailed={censusFailed}
        onCensusRetry={() => void summary.refetch()}
      />
    ) : null;

  const totals = shownData?.totals;
  const shownSums = useMemo(() => sumsOf(shown), [shown]);
  const loading = !shownData && (billed.isLoading || !billed.error);
  const ofTotal = (part: string, whole: string) => (filtered ? `${part} of ${whole}` : whole);
  const empty = !!shownData && shownData.totals.rows === 0;

  return (
    <DetailWorkspace onClose={() => setActiveId(null)} detail={detail}>
      <div className={`queries-layout${detail ? " queries-layout--detail-open" : ""}`}>
        {!detail && (
          <aside className="queries-facets" aria-label="Filters">
            <QueriesFacetPanel
              options={options}
              selection={selection}
              search={search}
              onSearchChange={setSearch}
              onToggle={(key, value, on) => applyNewSelection(toggleValue(selection, key, value, on))}
              onReset={() => {
                setSearch("");
                applyNewSelection({});
              }}
              loading={loading}
              assetValueLabels={assetValueLabels}
            />
          </aside>
        )}

        <div className="queries-main">
          <Heading level={4}>{tabTitle("queries")}</Heading>

          <WindowStatus
            status={windowStatus}
            onAction={(action: WindowStatusAction) => {
              if (action === "show") showRequested();
              else if (action === "stop") setStopped(true);
              // Stopped while loading: the load is still running, so it is simply wanted again; after a failure it restarts.
              // Wanted again: if it already finished meanwhile it is shown at once.
              else if (windowStatus?.kind === "stopped") {
                setStopped(false);
                if (offering) showRequested();
              }
              else void billed.refetch();
            }}
          />

          {billed.error && !billed.interim && (
            <MessageContainer variant="critical">
              <MessageContainer.Title>{billedFailure?.title}</MessageContainer.Title>
              <MessageContainer.Description>{billedFailure?.description}</MessageContainer.Description>
              <MessageContainer.Actions>
                <Button onClick={() => void billed.refetch()}>Retry</Button>
              </MessageContainer.Actions>
            </MessageContainer>
          )}

          <div className="queries-summary" aria-live="polite">
            <SummaryTile
              label="Rows in scope"
              loading={loading}
              value={totals ? ofTotal(shownSums.rows.toLocaleString("en-US"), totals.rows.toLocaleString("en-US")) : "—"}
            />
            <SummaryTile
              label="Billed GiB"
              loading={loading}
              value={totals ? ofTotal(formatBilledGiB(shownSums.billedGiB), formatBilledGiB(totals.billedGiB)) : "—"}
            />
            <SummaryTile
              label="Billed cost"
              loading={loading}
              value={totals ? ofTotal(formatUsd(shownSums.billedCost), formatUsd(totals.billedCost)) : "—"}
            />
          </div>

          {shownData?.truncatedBy === "response" && (
            <Text textStyle="small" style={SUBDUED}>
              {`The ${shownData.totals.rows.toLocaleString("en-US")} queries are too many to list one by one: the costliest are listed, and the smaller ones are combined per user, asset and data type (rows marked "combined"). Totals, users and assets cover every billed query.`}
            </Text>
          )}
          {shownData?.truncatedBy === "grail" && (
            <Text textStyle="small" style={SUBDUED}>
              A Grail result limit was reached for part of this period, so the rows and totals may undercount.
            </Text>
          )}

          <FilterField
            aria-label="Type to filter"
            placeholder={'Type to filter, e.g. assetType = "Dashboard"'}
            validatorMap={validatorMap}
            autoSuggestions
            defaultSuggestionsCount={{ empty: -1, filled: 10 }}
            value={filterValue}
            onChange={(value) => setFilterValue(value)}
            onFilter={({ syntaxTree, isValid }) => {
              if (!isValid) return;
              const next = filterTreeToSelection(syntaxTree);
              if (next === null) {
                setFilterMessage(UNSUPPORTED_FILTER_MESSAGE);
                return;
              }
              applyNewSelection(next);
            }}
          />
          {filterMessage && <Paragraph>{filterMessage}</Paragraph>}

          {empty ? (
            <Paragraph>No billed queries in this period</Paragraph>
          ) : (
            <div className="queries-table">
              <QueriesTable
                rows={shown}
                estimates={querySavings}
                requestEstimates={() => { setEstimatesWanted(true); if (censusFailed) void summary.refetch(); }}
                estimatesPending={censusWanted && !censusFailed && !querySavings}
                loading={loading}
                activeRowId={activeItem?.id ?? null}
                onActiveRowChange={onActiveRowChange}
                panelOpen={detail !== null}
                documentLabels={documentLabels}
                exportWindow={shownWindow ?? timeframe}
              />
            </div>
          )}
        </div>
      </div>
    </DetailWorkspace>
  );
};
