import React from "react";
import { Tooltip } from "@dynatrace/strato-components/overlays";
import { InformationIcon } from "@dynatrace/strato-icons";

export interface InfoTooltipProps {
  text: string;
  /** When given, the icon becomes keyboard focusable and is announced with this name. */
  ariaLabel?: string;
}

// UI Design Standards §1.5 — the reusable Tooltip + icon pattern for tile-level
// caveats/explanations. Not previously used anywhere in this app; added so the
// Overview summary tiles can state plainly that their figures are real sums, not
// projections, the same way the sibling Anomaly Detector Optimiser app already does.
export function InfoTooltip({ text, ariaLabel }: InfoTooltipProps) {
  const a11yProps = ariaLabel ? { tabIndex: 0, role: "img", "aria-label": ariaLabel } : {};
  return (
    <Tooltip text={text}>
      <span
        {...a11yProps}
        style={{
          display: "inline-flex",
          alignItems: "center",
          marginLeft: 4,
          cursor: "help",
          verticalAlign: "middle",
        }}
      >
        <InformationIcon size={14} />
      </span>
    </Tooltip>
  );
}
