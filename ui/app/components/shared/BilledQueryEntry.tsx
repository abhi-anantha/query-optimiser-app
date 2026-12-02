import React, { useState } from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Button } from "@dynatrace/strato-components/buttons";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { formatUsd } from "../../lib/format";
import "./DetailWorkspace.css";
import { useQueryText } from "../../lib/queryTextLoader";
import type { QueriesBilledRow, QueryTextCandidate } from "../../types/queriesBilled";
import { TYPE } from "../../lib/typography";

// R7b-2 round 2 — one billed query of the asset in the details panel's Evidence tab (opened
// from Queries): its DQL preview, table · user · executions · GiB · cost, the finding types of
// the census evidence pattern it matches, and, expanded, the full DQL (api/queryTextByKey) with
// any stored source query it matches.

const SUBDUED: React.CSSProperties = { color: Colors.Text.Neutral.Subdued };

const CHIP_STYLE: React.CSSProperties = {
  display: "inline-block",
  padding: "0 6px",
  borderRadius: 4,
  border: `1px solid ${Colors.Border.Neutral.Default}`,
  ...TYPE.small,
  color: Colors.Text.Neutral.Default,
};

const PREVIEW_STYLE: React.CSSProperties = {
  ...TYPE.codeSmall,
  overflow: "hidden",
  overflowWrap: "anywhere",
  whiteSpace: "pre-wrap",
};

const FULL_DQL_STYLE: React.CSSProperties = {
  margin: 0,
  maxHeight: 240,
  overflowY: "auto",
  whiteSpace: "pre-wrap",
  overflowWrap: "anywhere",
  ...TYPE.codeSmall,
  backgroundColor: Colors.Background.Container.Neutral.Default,
  padding: 8,
  borderRadius: 4,
};

const CANDIDATE_SOURCE: Record<QueryTextCandidate["source"], string> = {
  dashboard_tile: "Dashboard tile",
  notebook_section: "Notebook section",
  workflow_task: "Workflow task",
  anomaly_detector: "Anomaly detector",
};

/** Billed GiB: two decimals, three below 1 GiB. */
function formatGiBValue(value: number): string {
  return value.toLocaleString("en-US", { maximumFractionDigits: value < 1 ? 3 : 2 });
}

function DqlBlock({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Flex flexDirection="column" gap={2}>
      <Flex justifyContent="space-between" alignItems="center" gap={8}>
        <span style={{ ...TYPE.smallEmphasized, ...SUBDUED }}>{label}</span>
        <Button
          size="condensed"
          onClick={() => {
            void navigator.clipboard?.writeText(text).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
      </Flex>
      <pre style={FULL_DQL_STYLE}>{text}</pre>
    </Flex>
  );
}

export interface BilledQueryEntryProps {
  row: QueriesBilledRow;
  /** The queriesBilled window (the key for api/queryTextByKey). */
  from: string;
  to: string;
  /** Finding-type labels of the census evidence pattern(s) this query matches. */
  findingLabels: string[];
  selected: boolean;
  expanded: boolean;
  onToggle: () => void;
  /** Opens Ask Assist for the finding pattern this query matches; absent when it matches none. */
  onAskAssist?: () => void;
  askAssistLabel?: string;
}

export const BilledQueryEntry = React.forwardRef<HTMLDivElement, BilledQueryEntryProps>(function BilledQueryEntry(
  { row, from, to, findingLabels, selected, expanded, onToggle, onAskAssist, askAssistLabel = "Ask Assist →" },
  ref
) {
  const text = useQueryText(from, to, row.textKey, expanded && !row.rolledUp);
  const preview = row.queryText === null ? null : row.queryTextTruncated ? `${row.queryText}…` : row.queryText;

  let full: React.ReactNode = null;
  if (expanded && row.rolledUp) {
    full = (
      <span style={{ ...TYPE.small, ...SUBDUED }}>
        These smaller queries are combined so every user and asset keeps its billed cost in the list. Their cost is included in the totals.
      </span>
    );
  } else if (expanded) {
    if (text.status === "error") {
      full = (
        <Flex alignItems="center" gap={8}>
          <span style={{ ...TYPE.small }}>{`Could not load the full DQL: ${text.error?.message ?? "error"}`}</span>
          <Button size="condensed" onClick={text.retry}>
            Retry
          </Button>
        </Flex>
      );
    } else if (text.status !== "success") {
      full = <span style={{ ...TYPE.small, ...SUBDUED }}>Loading the full DQL…</span>;
    } else if (!text.item || !text.item.found || text.item.queryText === null) {
      full = preview ? (
        <Flex flexDirection="column" gap={2}>
          <DqlBlock text={preview} label="DQL (preview: the full text was not found in this period)" />
        </Flex>
      ) : (
        <span style={{ ...TYPE.small, ...SUBDUED }}>No query text: the execution was not found.</span>
      );
    } else {
      full = (
        <Flex flexDirection="column" gap={8}>
          <DqlBlock text={text.item.queryText} label="Full DQL (as executed; literals masked)" />
          {text.item.realQueryCandidates.map((candidate, index) => (
            <DqlBlock
              key={`${candidate.source}-${candidate.ref}-${index}`}
              text={candidate.queryText}
              label={`Source query (${candidate.label ?? CANDIDATE_SOURCE[candidate.source]})${
                candidate.variables?.length ? ` · uses ${candidate.variables.join(", ")}` : ""
              }`}
            />
          ))}
        </Flex>
      );
    }
  }

  return (
    <div
      ref={ref}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 6,
        padding: 10,
        borderRadius: 6,
        border: `1px solid ${Colors.Border.Neutral.Default}`,
        // The query opened from the Queries table: the same outline as a selected pattern.
        ...(selected ? { outline: `2px solid ${Colors.Border.Primary.Accent}`, outlineOffset: 1 } : {}),
      }}
    >
      {(selected || findingLabels.length > 0) && (
        <Flex alignItems="center" flexWrap="wrap" gap={6}>
          {selected && <span style={CHIP_STYLE}>Selected query</span>}
          {findingLabels.map((label) => (
            <span key={label} style={CHIP_STYLE}>
              {label}
            </span>
          ))}
        </Flex>
      )}
      {preview ? (
        <div className="qo-billed-query-preview" style={PREVIEW_STYLE} title={preview}>
          {preview}
        </div>
      ) : (
        <div style={{ ...TYPE.small, ...SUBDUED }}>No query text (execution not found)</div>
      )}
      <div style={{ ...TYPE.small, fontVariantNumeric: "tabular-nums", ...SUBDUED }}>
        {`${row.table ?? "—"} · ${row.user || "—"} · ${row.executions.toLocaleString("en-US")} executions · ${formatGiBValue(
          row.billedGiB
        )} GiB · ${formatUsd(row.billedCost)}`}
      </div>
      {full}
      <Flex gap={8} flexWrap="wrap">
        <Button size="condensed" onClick={onToggle} aria-expanded={expanded}>
          {expanded ? "Hide full DQL" : "Show full DQL"}
        </Button>
        {onAskAssist && (
          <Button size="condensed" onClick={onAskAssist}>
            {askAssistLabel}
          </Button>
        )}
      </Flex>
    </div>
  );
});
