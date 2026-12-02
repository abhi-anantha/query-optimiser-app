// The new view's tabs (V2 adopted 2026-11-02): fixed order and titles. Internal tab keys
// are the original ones, so every link-in keeps working.
export type NewTabKey = "overview" | "prioritise" | "queries";

/** Display order: Prioritise (map and Pattern Explorer) · Trend Analysis · Query Explorer (Queries page, every billed query). */
export const NEW_TAB_ORDER: readonly NewTabKey[] = ["prioritise", "overview", "queries"];

const NEW_TAB_TITLES: Record<NewTabKey, string> = {
  prioritise: "Prioritise",
  queries: "Query Explorer",
  overview: "Trend Analysis",
};

/** The tab selected on load. */
export const DEFAULT_NEW_TAB: NewTabKey = NEW_TAB_ORDER[0];

/** The visible title of a new-view tab, by internal key. */
export function tabTitle(key: NewTabKey): string {
  return NEW_TAB_TITLES[key];
}

/** The title of a tab, for in-app link labels. */
export function useTabTitle(key: NewTabKey): string {
  return tabTitle(key);
}
