// Phase 9, Step 0: this app had no inter-tab state-passing mechanism before this phase
// (confirmed via a real read of App.tsx — Strato's `Tabs` was used uncontrolled,
// `defaultIndex={0}` only, no `selectedIndex`/state lifted anywhere). The chosen real
// mechanism, confirmed against the installed `Tabs.d.ts`: `Tabs` supports a genuine
// controlled mode (`selectedIndex` + `onChange`, mutually exclusive with
// `defaultIndex`) — no need for URL-based routing or a hand-rolled tablist (the
// alternative pattern documented in UI Design Standards.md §1.2, deliberately NOT used
// here since the native controlled mode already does the job). The filter value itself
// is a second, small piece of state lifted to the same common ancestor (App.tsx) as the
// tab index, per rule #57 — not a global store, not URL state.

/** A single pending filter to apply once Query Inventory mounts/receives it. */
export interface PendingInventoryFilter {
  field: "user" | "table";
  value: string;
}
