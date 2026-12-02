import React, { useEffect, useMemo, useState } from "react";
import { useAppFunction } from "@dynatrace-sdk/react-hooks";
import { functions } from "@dynatrace-sdk/app-utils";
import { AppHeader, Flex, PageLayout } from "@dynatrace/strato-components/layouts";
import { Button } from "@dynatrace/strato-components/buttons";
import { Tab, Tabs } from "@dynatrace/strato-components/navigation";
import { Text } from "@dynatrace/strato-components/typography";
import { TimeframeSelector } from "@dynatrace/strato-components/filters";
import { ArrowLeftIcon, SettingIcon } from "@dynatrace/strato-icons";
import type { Timeframe } from "@dynatrace/strato-components/core";
import { Header } from "./components/Header";
import { DEFAULT_NEW_TAB, NEW_TAB_ORDER, tabTitle } from "./lib/newViewTabs";
import type { NewTabKey } from "./lib/newViewTabs";
import { Overview } from "./pages/Overview";
import { NewOverview } from "./pages/NewOverview";
import { QueryInventory } from "./pages/QueryInventory";
import { Queries, type QueriesLink, type QueriesRequest } from "./pages/Queries";
import { Attribution } from "./pages/Attribution";
import { defaultColumnVisibility } from "./components/recommendations/LiveLogLicensingAdvisor";
import { RecommendationsGovernance } from "./pages/RecommendationsGovernance";
import { AssetWorkspace } from "./pages/AssetWorkspace";
import { Quadrant } from "./pages/Quadrant";
import { RateCardValidation } from "./pages/RateCardValidation";
import { RateCardStaleBanner } from "./components/ratecard/RateCardStaleBanner";
import type { ResolvedRateCard } from "./types/rateCard";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { ConfigureModal, type ConfigureTab } from "./components/ConfigureModal";
import { ConfigureRateCard } from "./components/configure/ConfigureRateCard";
import { ConfigureAdmins } from "./components/configure/ConfigureAdmins";
import type { PendingInventoryFilter } from "./lib/crossTabNav";
import type { ResolvedAppSettings, SetAppSettingsResult } from "./types/appSettings";
import type { AdminEntryView, ResolvedAdminAccess, SetAdminAccessResult } from "./types/adminAccess";
import { maskEmail } from "./lib/format";
import { invalidateAppFunctionCache, useCachedAppFunction } from "./lib/appFunctionCache";
import { useSummaryLanes } from "./lib/useSummaryLanes";
import type { WindowStatusState } from "./components/shared/WindowStatus";
import type { WindowStatusAction } from "./lib/windowStatusText";
import "./App.css";

// Tabs' controlled `selectedIndex` addresses tabs positionally (confirmed via the
// installed Tabs.d.ts), not by name — a real, live bug was found here while adding the
// Attribution-tab-visibility toggle: with a raw numeric `selectedTabIndex`, turning
// Attribution on/off while sitting on a LATER tab (e.g. Rate Card Validation) silently
// left the user looking at whatever tab now occupies that same numeric slot, since
// inserting/removing Attribution shifts every later tab's real position. Fixed by
// tracking the selection by a stable key instead of a raw index — `selectedTabIndex`
// is derived fresh on every render from `visibleTabKeys.indexOf(selectedTabKey)`, so a
// tab list change can never point the selection at the wrong tab.
type TabKey =
  | "overview"
  | "queryInventory"
  | "attribution"
  | "recommendations"
  | "assetWorkspace"
  | "quadrant"
  | "rateCard";

// Requested directly by the user: default window shortened from 30 to 14 days so that
// Query Inventory's filtered search (api/inventoryEnriched.function.ts's FILTERED_LIMIT
// path) can scan the full time-scoped table before limiting without excessive real-world
// cost. Real absolute ISO8601 timestamps, not the Dynatrace-relative "now-14d" string
// form — confirmed via a real 400 INVALID_TIMESTAMP response that the backend's
// defaultTimeframeStart/End (and DQL's own fetch from:/to:) only accept ISO-8601/
// RFC3339 absolute timestamps (Bug #2 fix, Step 3). Used for the actual backend data
// range on first render — see DEFAULT_SELECTOR_VALUE below for why the TimeframeSelector
// itself is shown a different (relative) value than what's sent to the backend.
function defaultTimeframe(): { from: string; to: string } {
  const to = new Date();
  const from = new Date(to.getTime() - 14 * 24 * 60 * 60 * 1000);
  return { from: from.toISOString(), to: to.toISOString() };
}

// Real mechanism confirmed from the sibling Anomaly Detector Optimiser app
// (ui/app/App.tsx: `defaultValue={{ from: "now-30d", to: "now" }}`, rule #51) — Strato's
// own relative-time shorthand is what makes the selector itself DISPLAY a friendly
// "Last N days" label (none of Strato's small built-in preset list goes past "Last 7
// days" — confirmed via the installed `timeframe-presets.js` — but the selector still
// renders an arbitrary relative expression like this with a real human-readable label).
// Deliberately NOT used for the actual backend-bound range on first render: Bug #2's own
// finding is that a raw relative string like this is rejected by the backend with a real
// 400 error — `defaultTimeframe()` above (real, computed absolute ISO) is what's
// actually sent to every App Function before the user makes any real selection.
const DEFAULT_SELECTOR_VALUE = { from: "now-14d", to: "now" };

// R4: the new three-tab shell, plus the classic seven-tab view kept as a fallback until
// R9 (MASTER #53). The choice is remembered per browser; storage can be unavailable
// (private window, blocked site data), so every access is guarded.
type ViewMode = "new" | "classic";
const VIEW_MODE_KEY = "queryOptimiser.viewMode";

function readViewMode(): ViewMode {
  try {
    return window.localStorage.getItem(VIEW_MODE_KEY) === "classic" ? "classic" : "new";
  } catch {
    return "new";
  }
}

function writeViewMode(mode: ViewMode): void {
  try {
    window.localStorage.setItem(VIEW_MODE_KEY, mode);
  } catch {
    // Not remembered; the view still switches for this session.
  }
}

// Q20 P5: the tabs that read the shared `assetWorkspaceSummary` result. (Free Assets is
// no longer a Classic tab; the new view's Configure → Free assets is handled separately.)
const SUMMARY_TABS: readonly TabKey[] = ["assetWorkspace", "quadrant", "attribution"];

// TimeframeSelector's controlled value is a Timeframe (TimeValue objects: {absoluteDate,
// value, type}), but the default above is plain strings — normalize both shapes down to
// the plain {from, to} ISO strings App Functions accept. absoluteDate is always a real
// ISO8601 string regardless of whether the user picked a relative or absolute range.
function toBackendRange(
  tf: Timeframe | { from: string; to: string } | null
): { from: string; to: string } {
  if (!tf) return defaultTimeframe();
  return {
    from: typeof tf.from === "string" ? tf.from : tf.from.absoluteDate,
    to: typeof tf.to === "string" ? tf.to : tf.to.absoluteDate,
  };
}

// What the timeframe control shows for a shorter window the Query Explorer has on screen while the requested one loads:
// its relative expression ("now-7d") when the requested window ends now, else its own dates.
function shorterWindowSelector(shown: { from: string; to: string }, requestedSelectorTo: string): { from: string; to: string } {
  if (requestedSelectorTo !== "now") return { from: shown.from, to: shown.to };
  const spanMs = Date.parse(shown.to) - Date.parse(shown.from);
  const days = spanMs / (24 * 60 * 60 * 1000);
  return Number.isInteger(days) ? { from: `now-${days}d`, to: "now" } : { from: `now-${Math.round(spanMs / (60 * 60 * 1000))}h`, to: "now" };
}

// The same timeframe as the plain strings the control accepts back as its value ("now-7d" or an ISO date).
function toSelectorValue(tf: Timeframe | { from: string; to: string }): { from: string; to: string } {
  return {
    from: typeof tf.from === "string" ? tf.from : tf.from.value,
    to: typeof tf.to === "string" ? tf.to : tf.to.value,
  };
}

export const App = () => {
  // Keep preferences above tab content so tab unmounts do not reset selected columns.
  const [logBucketColumnVisibility, setLogBucketColumnVisibility] = useState<Record<string, boolean>>(defaultColumnVisibility);
  // null = "the user hasn't picked anything yet" — the selector shows the relative
  // "Last 30 days" shorthand, while the backend gets the real, computed absolute-ISO
  // 30-day range (defaultTimeframe()). Once the user picks something, onChange
  // provides Strato's own resolved Timeframe (with real absoluteDate fields), which
  // both the selector and the backend then use directly.
  const [timeframe, setTimeframe] = useState<
    Timeframe | { from: string; to: string } | null
  >(null);
  const requestedRange = useMemo(
    () => (timeframe ? toBackendRange(timeframe) : defaultTimeframe()),
    [timeframe]
  );
  // What the timeframe control shows for the requested window (its relative expression when it has one).
  const requestedWindow = useMemo(
    () => ({ ...requestedRange, selector: toSelectorValue(timeframe ?? DEFAULT_SELECTOR_VALUE) }),
    [requestedRange, timeframe]
  );

  // Quadrant Build Plan Q13e, Step 2 — the full `assetWorkspaceSummary` fetch (real
  // ~9-19s on this tenant, dominated by the integration cost census — measured live
  // this phase, see the build plan's own Q13e results), lifted here (rule #57) and
  // shared between Asset Workspace and Quadrant instead of each independently
  // calling its own `useAppFunction`. Real, confirmed root cause this fixes:
  // Strato's `Tabs` fully unmounts a non-selected tab's panel (no `keepMounted` is
  // set on any `Tab` in this file — confirmed by reading the installed `Tabs.js`,
  // which renders `null` for anything that is neither `keepMounted` nor the
  // selected index), and `useAppFunction` has no cache of its own across hook
  // instances (confirmed by reading `@dynatrace-sdk/react-hooks`' own source — a
  // bare per-call `useAsyncAbortable`). So switching from Asset Workspace to
  // Quadrant on the SAME window re-ran the entire census from scratch every time.
  //
  // Q20 P5: read through the session cache (lib/appFunctionCache.ts) and gated on
  // `summaryWanted` — no request at all until Asset Workspace, Quadrant or Attribution
  // has been opened once in this session; from then on (the hook lives here, so it
  // stays mounted) a timeframe change fetches the new window, and switching back to an
  // already-loaded window is served from the cache. Attribution reads this same result
  // rather than running its own call. Declared below `selectedTabKey`.

  // Phase 9, Step 0: cross-tab state, lifted to this common ancestor (rule #57) —
  // `selectedTabKey` drives Tabs' real controlled mode (see the TabKey comment above
  // for why a stable key, not a raw index, is tracked here); `pendingInventoryFilter`
  // is consumed once by Query Inventory (which clears it via onConsumePendingFilter so
  // the value becomes a normal, user-editable FilterField value afterward, not a
  // permanently-reapplied hidden filter — Step 9's requirement).
  const [selectedTabKey, setSelectedTabKey] = useState<TabKey>("overview");
  const [pendingInventoryFilter, setPendingInventoryFilter] =
    useState<PendingInventoryFilter | null>(null);

  // R4: new-shell state. Prioritise shows today's Quadrant page and Configure → Free
  // assets today's Free Assets page, so both count as summary readers below.
  const [viewMode, setViewMode] = useState<ViewMode>(readViewMode);
  // The new view's tab order and titles are fixed (lib/newViewTabs.ts).
  const [newTabKey, setNewTabKey] = useState<NewTabKey>(DEFAULT_NEW_TAB);
  const [configureOpen, setConfigureOpen] = useState(false);
  const [configureTab, setConfigureTab] = useState<ConfigureTab>("rateCard");
  const toggleViewMode = () => {
    const next: ViewMode = viewMode === "new" ? "classic" : "new";
    setViewMode(next);
    setConfigureOpen(false);
    writeViewMode(next);
  };

  const [summaryOpened, setSummaryOpened] = useState(false);
  const isSummaryTab =
    viewMode === "classic"
      ? SUMMARY_TABS.includes(selectedTabKey)
      : // R5 follow-up: the new Overview's Top apps reads the census (Dashboards / Notebooks
        // documents) but marks it opened itself (onTopAppsOpened), so it is off the Overview load.
        // R10: Explore (Queries) is not a summary tab: it reads the census only for an open
        // details panel (exploreCensusWanted below).
        newTabKey === "prioritise";
  useEffect(() => {
    if (isSummaryTab) setSummaryOpened(true);
  }, [isSummaryTab]);
  // R10 (Explore load): Explore loads `queriesBilled` alone. Its only census reader is the
  // details panel (the clicked asset's findings, patterns and quadrant), so the census is
  // requested while a panel is open there (Queries reports it through onCensusWanted), even
  // when another tab opened it before: on Explore a new window does not fetch the census
  // beside `queriesBilled`. A window already in the session cache (Overview loaded it) is
  // read from the cache with no new request.
  const [exploreCensusWanted, setExploreCensusWanted] = useState(false);
  const onExplore = viewMode === "new" && newTabKey === "queries";
  // The window of the rows the Query Explorer has on screen (its last 7 days first while a longer window loads).
  const [exploreShownWindow, setExploreShownWindow] = useState<{ from: string; to: string } | null>(null);
  // On the Query Explorer the control names the Explorer's own window: the shorter one while it is on screen, else the
  // requested one, which is the window the Explorer loads (Prioritise's window is not on screen there).
  const exploreSelector = !onExplore
    ? null
    : exploreShownWindow &&
        Date.parse(exploreShownWindow.to) - Date.parse(exploreShownWindow.from) < Date.parse(requestedRange.to) - Date.parse(requestedRange.from)
      ? shorterWindowSelector(exploreShownWindow, requestedWindow.selector.to)
      : (timeframe ?? DEFAULT_SELECTOR_VALUE);
  const summaryWanted = onExplore ? exploreCensusWanted : summaryOpened || isSummaryTab;
  // The summary loads automatically (lib/useSummaryLanes.ts): up to two windows at once on Prioritise, each a
  // complete, exact view of its own window; the longest one that finished is on screen, and a longer one replaces it
  // when it arrives (held while the user is elsewhere or has Prioritise's details panel open), or, when the shorter one
  // has been on screen for a while, is offered on the status line instead (laneState.ts swapDecision).
  const onPrioritise = viewMode === "new" && newTabKey === "prioritise";
  const [prioritiseBusy, setPrioritiseBusy] = useState(false);
  const summaryLanes = useSummaryLanes({
    requested: requestedWindow,
    enabled: summaryWanted,
    multiLane: onPrioritise,
    hold: !onPrioritise || prioritiseBusy,
  });
  const assetWorkspaceSummary = summaryLanes.result;
  // The one status line on Prioritise (components/shared/WindowStatus.tsx); "failed" keeps the page's own messages.
  const {
    phase: summaryPhase,
    shown: summaryShown,
    target: summaryTarget,
    lanesInFlight: summaryInFlight,
    ready: summaryReady,
    extendingTo: summaryExtendingTo,
    justUpgraded,
    acceptUpgrade: acceptSummaryUpgrade,
    stopExtending: stopSummaryExtending,
    loadLonger: loadSummaryLonger,
    switchChoices: summarySwitchChoices,
    switchTo: switchSummaryTo,
    failedWindows: summaryFailedWindows,
    retrying: summaryRetrying,
  } = summaryLanes;
  const onSummaryStatusAction = (action: WindowStatusAction, id?: string) => {
    if (action === "switch") {
      if (id) switchSummaryTo(id);
    } else if (action === "show") acceptSummaryUpgrade();
    else if (action === "stop") stopSummaryExtending();
    else loadSummaryLonger();
  };
  const summaryStartedAt = assetWorkspaceSummary.startedAt;
  const summaryWindowStatus = useMemo<WindowStatusState | null>(() => {
    // A longer window finished while the shorter one was being read: offered with a button, not swapped in.
    if (summaryPhase === "ready" && summaryShown && summaryReady) return { kind: "ready", shown: summaryShown.label, target: summaryReady.label };
    if (justUpgraded && summaryShown) return { kind: "upgraded", shown: summaryShown.label };
    // A try failed and the next one starts in a few seconds: nothing is running, so say so instead of going blank.
    if (summaryPhase === "loading" && summaryRetrying.length > 0) return { kind: "retrying", windows: summaryRetrying };
    if (summaryPhase === "loading") {
      return {
        kind: "loading",
        windows: summaryInFlight.map((r) => r.label),
        startedAt: summaryStartedAt,
        previous: summaryFailedWindows,
        choices: summarySwitchChoices,
      };
    }
    if (summaryPhase === "extending" && summaryShown) {
      // The window being waited for is the longest one still loading, or one already in but held while a details
      // panel is open (not the requested one, which a slow tenant never starts).
      return { kind: "extending", shown: summaryShown.label, target: (summaryExtendingTo ?? summaryTarget).label };
    }
    if (summaryPhase === "stopped" && summaryShown) {
      return { kind: "stopped", shown: summaryShown.label, target: (summaryExtendingTo ?? summaryTarget).label };
    }
    if (summaryPhase === "tooLarge" && summaryShown) return { kind: "tooLarge", shown: summaryShown.label, target: summaryTarget.label };
    // A longer window lost to a dropped connection: not retried by itself, so the line offers Try again.
    if (summaryPhase === "unreachable" && summaryShown) return { kind: "unreachable", shown: summaryShown.label, target: summaryTarget.label };
    return null;
  }, [
    summaryPhase,
    summaryShown,
    summaryTarget,
    summaryInFlight,
    summaryReady,
    summaryExtendingTo,
    justUpgraded,
    summaryStartedAt,
    summaryFailedWindows,
    summarySwitchChoices,
    summaryRetrying,
  ]);
  const shownWindow = summaryLanes.shown;
  // Every other call follows the window on screen, so the page never mixes windows.
  const backendRange = useMemo(
    () => (shownWindow ? { from: shownWindow.from, to: shownWindow.to } : requestedRange),
    [shownWindow, requestedRange]
  );

  // A rate-card save/reset changes cost figures without changing the window: mark every
  // cached result stale (each refetches the next time its tab is opened — the same
  // fresh-on-open behaviour tabs had before the cache), and refetch the shared summary
  // now if it is in use. getRateCard is excluded because RateCardEditor already
  // refetched it itself just before calling this.
  const handleRateCardChanged = () => {
    invalidateAppFunctionCache({ except: ["getRateCard"] });
    if (summaryWanted) void assetWorkspaceSummary.refetch();
  };

  // R7: a link into the new Queries tab, applied once when it opens (then consumed).
  const [queriesRequest, setQueriesRequest] = useState<QueriesRequest | null>(null);
  const openQueries = (link: QueriesLink | null) => {
    setQueriesRequest(link ? { ...link, nonce: Date.now() } : null);
    setNewTabKey("queries");
  };

  const navigateToInventoryWithFilter = (field: PendingInventoryFilter["field"], value: string) => {
    setPendingInventoryFilter({ field, value });
    if (viewMode === "new") setNewTabKey("queries");
    else setSelectedTabKey("queryInventory");
  };

  // Requested directly by the user: the Attribution tab is hidden by default and only
  // shown once toggled on from the Rate Card Validation (admin) tab — same
  // Document-service persistence mechanism as the Rate Card (api/appSettings.ts),
  // fetched once here (the common ancestor of every tab, rule #57) so the very first
  // render already reflects the real saved value instead of flashing the tab visible.
  // Local state starts `false` (hidden) to match "hidden by default" even before the
  // fetch resolves.
  const appSettings = useAppFunction<ResolvedAppSettings>({ name: "getAppSettings", data: {} });
  const [showAttributionTab, setShowAttributionTab] = useState(false);
  const [attributionToggleLoading, setAttributionToggleLoading] = useState(false);
  const [attributionToggleMessage, setAttributionToggleMessage] = useState<
    { variant: "success" | "critical"; text: string } | null
  >(null);

  useEffect(() => {
    if (appSettings.data) setShowAttributionTab(appSettings.data.settings.showAttributionTab);
  }, [appSettings.data]);

  // Real, confirmed bug found while building this feature: useAppFunction's own
  // `refetch(...)` (see RateCardEditor.tsx's identical pre-existing pattern) silently
  // discards whatever argument is passed to it — it always re-runs the function call
  // with the SAME `data` the hook was created with (confirmed by reading
  // @dynatrace-sdk/react-hooks' own source: `refetch: result.execute`, whose closure
  // captures the original `data`, not any later call-time argument). A live network
  // trace confirmed `setAppSettingsFn.refetch({ showAttributionTab: checked })` was
  // sending an EMPTY POST body to the backend every time. Calling `functions.call`
  // directly (the same lower-level primitive useAppFunction itself wraps) is the real
  // fix — it takes a genuine per-call `data` payload.
  const handleToggleAttributionTab = async (checked: boolean) => {
    setAttributionToggleMessage(null);
    setAttributionToggleLoading(true);
    setShowAttributionTab(checked); // optimistic — reverted below on a real save failure
    try {
      const response = await functions.call("setAppSettings", {
        data: { showAttributionTab: checked },
      });
      const result = (await response.json()) as SetAppSettingsResult;
      if (result?.success) {
        setAttributionToggleMessage({
          variant: "success",
          text: checked ? "Attribution tab is now visible." : "Attribution tab is now hidden.",
        });
      } else {
        setShowAttributionTab(!checked);
        setAttributionToggleMessage({ variant: "critical", text: result?.message ?? "Save failed." });
      }
    } catch {
      setShowAttributionTab(!checked);
      setAttributionToggleMessage({ variant: "critical", text: "Save failed. Please try again." });
    } finally {
      setAttributionToggleLoading(false);
    }
  };

  // Requested directly by the user: a self-service admin list gating both the Rate Card
  // editor and the toggle above — fetched once here (same rule #57 common-ancestor
  // convention) so RateCardValidation and its children never need their own fetch.
  // Bootstrap and symmetric-rights rules live server-side in api/adminAccess.ts; this is
  // just the UI wiring, same functions.call-direct pattern as handleToggleAttributionTab
  // above (useAppFunction's refetch() cannot take a genuine per-call payload either).
  const adminAccess = useAppFunction<ResolvedAdminAccess>({ name: "getAdminAccess", data: {} });
  const [adminActionLoading, setAdminActionLoading] = useState(false);
  const [adminActionMessage, setAdminActionMessage] = useState<
    { variant: "success" | "critical"; text: string } | null
  >(null);

  // R1: add by email (the server resolves the caller's own email to their user ID and
  // stores any other email as pending until that person first uses the app); remove by
  // user ID, or by email for a pending entry. Emails are shown masked.
  const handleAdminAction = async (action: "add" | "remove", target: string | AdminEntryView) => {
    setAdminActionMessage(null);
    setAdminActionLoading(true);
    // R8: Configure → Admins adds by email or by user ID (anything without "@").
    const data =
      typeof target === "string"
        ? target.includes("@")
          ? { action, email: target }
          : { action, userId: target }
        : target.userId
          ? { action, userId: target.userId }
          : { action, pendingEmail: target.email ?? "" };
    const label =
      typeof target === "string"
        ? target.includes("@")
          ? maskEmail(target)
          : "User ID"
        : target.email
          ? maskEmail(target.email)
          : "Admin";
    try {
      const response = await functions.call("setAdminAccess", { data });
      const result = (await response.json()) as SetAdminAccessResult;
      if (result?.success) {
        setAdminActionMessage({
          variant: "success",
          text: action === "add" ? `${label} added as admin.` : `${label} removed.`,
        });
        void adminAccess.refetch();
      } else {
        setAdminActionMessage({ variant: "critical", text: result?.message ?? "Save failed." });
      }
    } catch {
      setAdminActionMessage({ variant: "critical", text: "Save failed. Please try again." });
    } finally {
      setAdminActionLoading(false);
    }
  };

  // R2 (U8): the rate card is read here too (same cached key as the Rate Card tab) so the
  // staleness banner can sit at the top of the app shell.
  const rateCard = useCachedAppFunction<ResolvedRateCard>({ name: "getRateCard", data: {} });

  // The real, ordered list of tabs currently rendered — Attribution only appears when
  // toggled on. Deriving `selectedIndex` from this on every render (rather than storing
  // a raw index) is what makes the fix described in the TabKey comment above actually
  // work. Attribution can only be toggled off from Rate Card Validation (there's no
  // self-hide control on Attribution's own tab), so the active tab is never the one
  // that disappears — the Math.max(0, ...) guard below is a general safety fallback,
  // not a case this app's UI can actually trigger.
  // Requested directly by the user: tab order is Overview, Quadrant, Asset Workspace,
  // Recommendations, Query Inventory, Attribution (only when enabled — between Query
  // Inventory and Rate Card Validation), Rate Card Validation. Free Assets is hidden in
  // Classic; it lives in the new view's Configure → Free assets.
  const visibleTabKeys: TabKey[] = useMemo(
    () => [
      "overview",
      "quadrant",
      "assetWorkspace",
      "recommendations",
      "queryInventory",
      ...(showAttributionTab ? (["attribution"] as const) : []),
      "rateCard",
    ],
    [showAttributionTab]
  );
  const selectedIndex = Math.max(0, visibleTabKeys.indexOf(selectedTabKey));

  const handleTabsChange = (index: number) => {
    const key = visibleTabKeys[index];
    if (key) setSelectedTabKey(key);
  };

  // Today's pages, shared by both shells (only one shell is mounted at a time).
  const overviewPage = (
    <Overview timeframe={backendRange} onNavigateToInventoryWithFilter={navigateToInventoryWithFilter} />
  );
  // R5: the new view's Overview; the classic view keeps `overviewPage` above.
  const newOverviewPage = (
    <NewOverview
      timeframe={backendRange}
      summaryResult={assetWorkspaceSummary}
      onTopAppsOpened={() => setSummaryOpened(true)}
      onOpenQueries={() => openQueries(null)}
      onOpenQueriesForUser={(userEmail) => openQueries({ kind: "user", userEmail })}
      onOpenQueriesForApp={(attribution) => openQueries({ kind: "app", attribution })}
    />
  );
  const quadrantPage = (
    <Quadrant
      summaryResult={assetWorkspaceSummary}
      loadPhase={summaryLanes.phase}
      windowStatus={summaryWindowStatus}
      onWindowStatusAction={onSummaryStatusAction}
    />
  );
  // R6: the new view's Prioritise (map only, shared details panel); the classic view keeps
  // `quadrantPage` above. Its "all assets" link opens Queries unfiltered (R7b-2: one table
  // of every billed query; Group by asset is gone).
  const prioritisePage = (
    <Quadrant
      view="prioritise"
      summaryResult={assetWorkspaceSummary}
      loadPhase={summaryLanes.phase}
      windowStatus={summaryWindowStatus}
      onWindowStatusAction={onSummaryStatusAction}
      onBusyChange={setPrioritiseBusy}
    />
  );
  // R7 / R7b-2: the new view's Queries tab (every billed query); the classic view keeps
  // `queryInventoryPage` below.
  const queriesPage = (
    <Queries
      timeframe={requestedRange}
      summaryResult={assetWorkspaceSummary}
      onCensusWanted={setExploreCensusWanted}
      request={queriesRequest}
      onConsumeRequest={() => setQueriesRequest(null)}
      onShownWindowChange={setExploreShownWindow}
    />
  );
  const queryInventoryPage = (
    <QueryInventory
      timeframe={backendRange}
      pendingFilter={pendingInventoryFilter}
      onConsumePendingFilter={() => setPendingInventoryFilter(null)}
    />
  );
  // R8: the Configure dialog's own tabs (the classic view keeps Rate Card Validation, its
  // Manage Admins sheet as they were; its Free Assets tab is hidden).
  const resolvedAdminAccess: ResolvedAdminAccess = adminAccess.data ?? {
    admins: [],
    currentUserEmail: null,
    isCurrentUserAdmin: false,
    bootstrapOpen: false,
    firstAdminViaTestConnection: false,
  };
  const configureRateCard = (
    <ConfigureRateCard
      isAdmin={resolvedAdminAccess.isCurrentUserAdmin}
      firstAdminViaTestConnection={resolvedAdminAccess.firstAdminViaTestConnection ?? false}
      onRateCardChanged={handleRateCardChanged}
      onAdminAccessChanged={() => void adminAccess.refetch()}
    />
  );
  const configureAdmins = (
    <ConfigureAdmins
      adminAccess={resolvedAdminAccess}
      loading={adminActionLoading}
      message={adminActionMessage}
      onAdd={(value) => void handleAdminAction("add", value)}
      onRemove={(admin) => void handleAdminAction("remove", admin)}
    />
  );
  const rateCardValidationPage = (
    <RateCardValidation
      timeframe={backendRange}
      showAttributionTab={showAttributionTab}
      onToggleAttributionTab={(checked) => void handleToggleAttributionTab(checked)}
      attributionToggleLoading={attributionToggleLoading}
      attributionToggleMessage={attributionToggleMessage}
      adminAccess={
        adminAccess.data ?? {
          admins: [],
          currentUserEmail: null,
          isCurrentUserAdmin: false,
          bootstrapOpen: false,
          firstAdminViaTestConnection: false,
        }
      }
      adminActionLoading={adminActionLoading}
      adminActionMessage={adminActionMessage}
      onAddAdmin={(email) => void handleAdminAction("add", email)}
      onRemoveAdmin={(admin) => void handleAdminAction("remove", admin)}
      onRateCardChanged={handleRateCardChanged}
      onAdminAccessChanged={() => void adminAccess.refetch()}
    />
  );

  // The timeframe selector and Configure button: in the header in the new view, in the
  // content row in Classic; same components, same state.
  const isNewView = viewMode === "new";
  const timeframeControl = (
    <TimeframeSelector
      // The control always names the window on screen; picking another one starts a new automatic load.
      value={
        exploreSelector ?? (shownWindow && shownWindow.id !== "requested" ? shownWindow.selector : (timeframe ?? DEFAULT_SELECTOR_VALUE))
      }
      onChange={(next) => setTimeframe(next)}
    />
  );
  const configureButton = (
    <Button onClick={() => setConfigureOpen(true)}>
      <Button.Prefix>
        <SettingIcon />
      </Button.Prefix>
      Configure
    </Button>
  );
  // The new view's tabs as header navigation items (an array, so
  // AppHeader.Navigation sees each item). Selecting one sets newTabKey.
  const newViewNavigation = isNewView
    ? NEW_TAB_ORDER.map((key) => (
        <AppHeader.NavigationItem
          key={key}
          as="button"
          type="button"
          isSelected={key === newTabKey}
          onClick={() => setNewTabKey(key)}
        >
          {tabTitle(key)}
        </AppHeader.NavigationItem>
      ))
    : undefined;
  const newViewActions = isNewView ? (
    <>
      {timeframeControl}
      {configureButton}
    </>
  ) : undefined;
  const newTabPage = (key: NewTabKey) => (
    <ErrorBoundary label={`${tabTitle(key)} tab content`}>
      {key === "overview" ? newOverviewPage : key === "prioritise" ? prioritisePage : queriesPage}
    </ErrorBoundary>
  );

  return (
    <PageLayout>
      {/* Boundary 1 of 2: guards the AppHeader/Navigation/Tabs shell as one unit — if
          this fires, the tab strip itself (not any one tab's content) is broken. */}
      <ErrorBoundary label="App shell (header + tab navigation)">
        <PageLayout.Header>
          <Header
            viewMode={viewMode}
            onToggleView={toggleViewMode}
            navigation={newViewNavigation}
            actions={newViewActions}
          />
        </PageLayout.Header>
        <PageLayout.Content>
          {/* Q19-0a — bounded tab area (App.css): the intro/timeframe row keeps its
              natural height and the selected tab's panel takes the rest of the window
              height and scrolls inside itself, so a tab can lay out against a real
              height (Quadrant's map + details grid) instead of measuring the window. */}
          <Flex flexDirection="column" gap={16} padding={16} className="app-shell">
            {!isNewView && (
            <Flex
              justifyContent="space-between"
              alignItems="center"
              flexWrap="wrap"
              gap={12}
              className="app-shell__intro"
            >
              {/* Mirrors app.config.json's app.description verbatim — same pattern as the
                  sibling Anomaly Detector Optimiser app's App.tsx — so a user doesn't need
                  to open the Hub manage view to see what this app does. */}
              {/* The new view has its own intro line; Classic keeps the original. */}
              <Text>
                {isNewView
                  ? "Prioritise, seek recommendations and govern DQL query, ingest, and retain cost across Grail."
                  : "Audit, attribute, and govern DQL query, ingest, and retain cost across Grail."}
              </Text>
              {/* R4: Configure sits next to the timeframe (mockup header). The classic
                  view has its own Rate Card Validation tab, so it shows the way back instead. */}
              {/* Classic only: the new view has these in the header. */}
              {!isNewView && (
              <Flex alignItems="center" flexWrap="wrap" gap={8}>
                {timeframeControl}
                <Button onClick={toggleViewMode}>
                  <Button.Prefix>
                    <ArrowLeftIcon />
                  </Button.Prefix>
                  Back to new view
                </Button>
              </Flex>
              )}
            </Flex>
            )}
            <RateCardStaleBanner
              rateCard={rateCard.data}
              isAdmin={adminAccess.data?.isCurrentUserAdmin ?? false}
              refetchRateCard={() => void rateCard.refetch()}
              onRateCardChanged={handleRateCardChanged}
            />
            {isNewView ? (
              // The tabs are in the header; the selected page takes the bounded,
              // self-scrolling area a tab panel would (Q19-0a, App.css): flex-basis 0 +
              // min-height 0 + overflow-y auto.
              <div
                style={{ flex: "1 1 0", minHeight: 0, width: "100%", overflowY: "auto", boxSizing: "border-box" }}
              >
                {newTabPage(newTabKey)}
              </div>
            ) : (
            <Tabs
              selectedIndex={selectedIndex}
              onChange={handleTabsChange}
              panelOverflow="scroll-y"
              className="app-shell__tabs"
            >
              <Tab title="Overview">
                {/* Boundary 2 of 2: guards this tab's content in isolation — if this
                    fires, the shell/other tabs stay usable, only Overview is affected. */}
                <ErrorBoundary label="Overview tab content">
                  {overviewPage}
                </ErrorBoundary>
              </Tab>
              <Tab title="Quadrant">
                <ErrorBoundary label="Quadrant tab content">
                  {quadrantPage}
                </ErrorBoundary>
              </Tab>
              <Tab title="Asset Workspace">
                <ErrorBoundary label="Asset Workspace tab content">
                  <AssetWorkspace timeframe={backendRange} summaryResult={assetWorkspaceSummary} />
                </ErrorBoundary>
              </Tab>
              <Tab title="Recommendations">
                <ErrorBoundary label="Recommendations / Governance tab content">
                  <RecommendationsGovernance timeframe={backendRange} columnVisibility={logBucketColumnVisibility} onColumnVisibilityChange={setLogBucketColumnVisibility} />
                </ErrorBoundary>
              </Tab>
              <Tab title="Query Inventory">
                <ErrorBoundary label="Query Inventory tab content">
                  {queryInventoryPage}
                </ErrorBoundary>
              </Tab>
              {showAttributionTab && (
                <Tab title="Attribution">
                  <ErrorBoundary label="Attribution tab content">
                    <Attribution timeframe={backendRange} summaryResult={assetWorkspaceSummary} />
                  </ErrorBoundary>
                </Tab>
              )}
              <Tab title="Rate Card Validation" prefixIcon={<SettingIcon />}>
                <ErrorBoundary label="Rate Card Validation tab content">
                  {rateCardValidationPage}
                </ErrorBoundary>
              </Tab>
            </Tabs>
            )}
          </Flex>
          {viewMode === "new" && (
            <ConfigureModal
              show={configureOpen}
              onDismiss={() => setConfigureOpen(false)}
              selectedTab={configureTab}
              onSelectTab={setConfigureTab}
              rateCardContent={
                <ErrorBoundary label="Configure: rate card content">{configureRateCard}</ErrorBoundary>
              }
              adminsContent={
                <ErrorBoundary label="Configure: admins content">{configureAdmins}</ErrorBoundary>
              }
            />
          )}
        </PageLayout.Content>
      </ErrorBoundary>
    </PageLayout>
  );
};
