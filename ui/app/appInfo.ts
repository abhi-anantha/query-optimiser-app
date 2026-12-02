export const APP_INFO = {
  githubRepository: "https://github.com/abhi-anantha/query-optimiser-app",
  githubIssues: "https://github.com/abhi-anantha/query-optimiser-app/issues",
  enhancementRequest: "https://github.com/abhi-anantha/query-optimiser-app/issues/new",
  applicationDocumentation:
    "https://github.com/abhi-anantha/query-optimiser-app/blob/main/docs/index.md",
  dynatraceDocumentation: "https://docs.dynatrace.com/docs",
  // About screenshot strip: one masked screenshot per new-view tab (2026-11-03).
  screenshots: [
    { src: "/ui/assets/about-overview.png", caption: "Prioritise: assets by cost and effort to fix" },
    { src: "/ui/assets/about-explore.png", caption: "Query Explorer: every billed query" },
    { src: "/ui/assets/about-trend.png", caption: "Trend Analysis: Grail spend over time" },
  ],
} as const;

interface ReleaseNote {
  version: string;
  /** ISO date (YYYY-MM-DD); the About dialog shows it as DD/MM/YYYY. */
  date: string;
  whatsNew: readonly string[];
  fixes?: readonly string[];
}

// Newest first.
export const RELEASE_NOTES: readonly ReleaseNote[] = [
  {
    version: "0.8.5",
    date: "2026-12-03",
    whatsNew: [
      "Each quadrant on the Prioritise map has an info icon that explains what its bubbles mean.",
      "Bucket licensing is now Bucket strategy, and it detects Retain with Included Queries from billing.",
      "Trend Analysis can compare the selected timeframe with the previous period or a custom range, and marks daily cost spikes.",
      "Prioritise and Query Explorer show an estimated saving for each finding, never more than its billed cost.",
      "A new app icon in the launcher.",
    ],
    fixes: [
      "Bubbles on the Prioritise map keep their height by cost, and assets with no findings no longer stack in Deprioritise.",
      "The daily trend chart stops at the end of the selected timeframe.",
      "Admins come only from each environment's own admin list. The first admin is set by a successful rate card Test connection.",
      "Removed features that were not part of the planned release: team chargeback, finding review status, monthly budgets and the month-end forecast.",
    ],
  },
  {
    version: "0.7.0",
    date: "2026-11-18",
    whatsNew: [
      "Trend Analysis adds Bucket licensing: for each log bucket it compares usage-based billing with Retain with Included Queries and gives a suggestion.",
      "The Query, Ingest & Process and Retain cards show the estimated cost per GiB, and how it changed from the first half of the timeframe to the second.",
      "Trend Analysis adds Compare halves: the first half of the timeframe against the second, with the biggest movers by bucket or app.",
      "Long timeframes no longer leave you waiting: Prioritise and Query Explorer show a recent window first (for example the last 7 days) while the full timeframe loads. A line says which window is on screen, and you can switch to the full timeframe or keep the shorter one. If a load runs long or the connection drops, the app retries and falls back to a shorter window.",
    ],
    fixes: ["Query Explorer and the other detail pages no longer show a second scrollbar."],
  },
  {
    version: "0.6.0",
    date: "2026-11-05",
    whatsNew: [
      "New layout: Prioritise (Act-First Map and Pattern Explorer), Trend Analysis and Query Explorer, with a details panel that is always open.",
      "Everything follows billing: users, executions, findings and their dollar figures come only from queries that were billed, so Prioritise, Trend Analysis and Query Explorer agree.",
      "Query Explorer lists every billed query and user, and offers Ask Assist on each query that has a finding.",
      "Trend Analysis adds a daily Query cost trend for Logs and Traces, next to Ingest & Process and Retain.",
      "Finds more wasteful queries: scans of buckets that match nothing, queries that return nothing, and timeframes wider than needed.",
      "Ask Assist now covers apps, integrations and workflows, and can return an optimised DQL with each change marked.",
      "Timeframes up to 90 days work, and load faster.",
    ],
  },
  {
    version: "0.5.0",
    date: "2026-11-02",
    whatsNew: [
      "New Overview, Explore and Trend Analysis tabs.",
      "Costs come from Dynatrace billing events only.",
      "Contracted rate card fetched from your account.",
      "Real names for dashboards and notebooks you can open.",
    ],
    fixes: ["Clearer errors for invalid timeframes.", "Faster Explore loading."],
  },
  {
    version: "0.4.0",
    date: "2026-10-22",
    whatsNew: [
      "Quadrant view to prioritise assets by cost and effort to fix.",
      "Ask Davis Assist for recommendations.",
    ],
  },
  {
    version: "0.3.0",
    date: "2026-09-21",
    whatsNew: ["Log Licensing Advisor for custom log buckets."],
  },
  {
    version: "0.2.5",
    date: "2026-09-18",
    whatsNew: ["Cost of integrations and API callers."],
    fixes: ["Faster, more reliable Asset Workspace."],
  },
  {
    version: "0.2.0",
    date: "2026-09-16",
    whatsNew: ["Asset Workspace: one remediation queue per asset."],
  },
  {
    version: "0.1.13",
    date: "2026-09-13",
    whatsNew: ["Real DQL for masked queries.", "Improved recommendations and query inventory."],
  },
  {
    version: "0.0.60",
    date: "2026-08-24",
    whatsNew: [
      "Initial release: query, ingest and retain cost, six governance recommendations and an editable rate card.",
    ],
  },
];
