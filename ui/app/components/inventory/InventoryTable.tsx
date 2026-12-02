import React, { useMemo } from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { formatGiB, formatUsd, maskEmail } from "../../lib/format";
import { canonicalizeDocumentId } from "../../lib/documentId";
import { buildDocumentDeepLink } from "../../lib/deepLink";
import type { EnrichedInventoryRow } from "../../types/inventory";

export type EnrichedInventoryRowWithId = EnrichedInventoryRow & { id: string };

// Pagination switched to DataTable's own native <DataTable.Pagination> slot (real,
// documented mechanism — confirmed via the installed pagination-types.d.ts) instead of
// hand-rolled prev/next state, per user request to increase the page size to 10.
// autoResetPageIndex defaults to true, so a search no longer needs a manual page-reset
// effect either.
const PAGE_SIZE = 10;

export interface InventoryTableProps {
  rows: EnrichedInventoryRow[];
  loading: boolean;
  activeRowId: string | null;
  onActiveRowChange: (row: EnrichedInventoryRowWithId | null) => void;
}

function truncate(text: string, maxLength: number): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  return singleLine.length > maxLength ? `${singleLine.slice(0, maxLength)}…` : singleLine;
}

export function InventoryTable({
  rows,
  loading,
  activeRowId,
  onActiveRowChange,
}: InventoryTableProps) {
  // Filtering moved backend-side (Bug #5 fix, Phase 5a, Step 3) — `rows` already
  // reflects the FilterField query the parent (QueryInventory.tsx) sent to
  // inventoryEnriched. This component only sorts/paginates/displays.
  //
  // Row id must be stable content-based identity, not array position: the installed
  // DataTable resets `activeRow` to null internally whenever its `data` reference
  // changes (confirmed in useRowInteractivity.js), and this app's underlying billing
  // data genuinely drifts between refetches (confirmed repeatedly elsewhere in this
  // build) — a positional `String(index)` id would silently start pointing at a
  // DIFFERENT row after a refetch reorders the sort, which can reopen/re-target the
  // detail sheet for the wrong row instead of cleanly closing it. queryText is
  // guaranteed unique per row since api/inventoryEnriched.function.ts's query now ends
  // with `| dedup exec.queryText`.
  const sortedWithId = useMemo<EnrichedInventoryRowWithId[]>(
    () =>
      [...rows]
        .sort((a, b) => b.billedGiB - a.billedGiB)
        .map((row) => ({ ...row, id: row.queryText })),
    [rows]
  );

  // Same DataTable sort bug found in CostByBucketTable (Bug #2): sortType defaults to
  // 'text', and these accessors return pre-formatted strings, so sort was lexicographic
  // not numeric. sortAccessor supplies the raw value for sorting only.
  const columns = useMemo<DataTableColumnDef<EnrichedInventoryRowWithId>[]>(
    () => [
      {
        // Real crash (RangeError: Invalid time value) confirmed via the installed
        // CellFormatter source: the datetime columnType's cell renderer calls
        // Number(value), not new Date(value) — a raw ISO string like
        // "2026-08-16T20:09:36.958000000Z" coerces to NaN via Number(), which then
        // throws inside Intl.DateTimeFormat. accessor must return real epoch ms.
        id: "timestamp",
        header: "Timestamp",
        accessor: (row) => new Date(row.timestamp).getTime(),
        columnType: "datetime",
        formatter: "datetime",
        sortType: "number",
      },
      { id: "dataTable", header: "Table", accessor: "dataTable" },
      { id: "userEmail", header: "User", accessor: (row) => maskEmail(row.userEmail) },
      {
        id: "applicationContext",
        header: "App Context",
        accessor: (row) => row.applicationContext || "—",
      },
      {
        // Phase 23 (explicit user decision): replaces the old raw "Document ID" column,
        // which could show a value with a trailing URL query-string artifact appended —
        // never a real document's own identity, just an artifact of how client.source
        // happened to be recorded for that execution (see Phase 21a/22's
        // canonicalisation work). Uses a REAL,
        // documented, non-custom-cell mechanism (`columnType: "markdown"`, per this
        // app's own installed column-types-types.d.ts — not the hand-rolled `cell:`
        // renderer rule #46 warns about) so an accessor returning `[text](url)` renders
        // as a real anchor natively. Canonicalizes the id before building the link and
        // before deciding link text, so the suffix never appears anywhere. Non-document
        // rows (no appType/documentId — automation/workflow/API-sourced) show an honest
        // em dash, never a broken link.
        id: "document",
        header: "Document",
        columnType: "markdown",
        config: {
          customComponentMappings: {
            a: ({ href, children }) => (
              <a href={href} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            ),
          },
        },
        accessor: (row) => {
          if (!row.documentId || !row.appType) return "—";
          const canonicalId = canonicalizeDocumentId(row.documentId);
          const link = buildDocumentDeepLink(row.appType, canonicalId);
          const linkText = row.appType === "notebook" ? "Open Notebook" : "Open Dashboard";
          return link ? `[${linkText}](${link})` : "—";
        },
      },
      {
        id: "billedGiB",
        header: "Billed Size",
        accessor: (row) => formatGiB(row.billedGiB),
        sortType: "number",
        sortAccessor: (row) => row.billedGiB,
      },
      {
        // Ad-hoc user report (2026-09-15): this tab showed real, correct GiB figures
        // (independently confirmed against the real billing event for a real notebook
        // query) but never converted them to a dollar estimate — every other tab that
        // shows cost already does, via the same rate-card mechanism. Uses the REAL
        // billed GiB this tab already has (not an estimate), unlike the Recommendations
        // tables' own scanned-GiB-based estimate.
        id: "billedUsd",
        header: "Est. Cost",
        accessor: (row) => formatUsd(row.billedUsd),
        sortType: "number",
        sortAccessor: (row) => row.billedUsd,
      },
      {
        // Phase 23: maxWidth added so a long real DQL string cannot push Billed
        // Size/Est. Cost/the Document link past the horizontal fold — this column is
        // last specifically so it's the one that gets clipped, not the others.
        id: "queryText",
        header: "DQL",
        accessor: (row) => truncate(row.queryText, 80),
        maxWidth: 320,
      },
    ],
    []
  );

  return (
    <Flex flexDirection="column" gap={8}>
      {/* Phase 23 (explicit user decision): the table now shows only Billed Size — the
          real, customer-facing chargeable quantity — dropping the separate Scanned
          column that previously needed its own explanatory tooltip here (users kept
          confusing the two). Scanned (on-demand) and Scanned (included tier) remain
          real, visible fields in the detail panel (see InventoryDetailSheet.tsx) for
          diagnostic transparency — not removed from the API or app, just no longer a
          primary list column. */}
      <DataTable
        data={sortedWithId}
        columns={columns}
        sortable
        loading={loading}
        rowId={(row) => row.id}
        // Bug #5 fresh diagnosis (Phase 5a): the reopen loop is NOT the row-id issue
        // fixed in Bug #4 (kept, still correct, but not sufficient). Real cause,
        // confirmed by reading useRowInteractivityProps.js: bare `interactiveRows`
        // (=true) enables `autoActivate` (real documented default), which calls
        // row.toggleActivated() whenever a NON-activated row receives DOM focus — not
        // just on click. Closing the Sheet restores focus to the row that opened it
        // (standard dialog a11y behavior), which re-activates it, reopening the Sheet,
        // whose close then restores focus again — an infinite loop. autoActivate only
        // controls the focus path; click and Enter-key activation are unaffected.
        interactiveRows={{ autoActivate: false }}
        activeRow={activeRowId}
        onActiveRowChange={(id) => {
          onActiveRowChange(sortedWithId.find((row) => row.id === id) ?? null);
        }}
        defaultLineWrap
      >
        <DataTable.Pagination defaultPageSize={PAGE_SIZE} />
      </DataTable>
    </Flex>
  );
}
