import React from "react";
import { QUADRANT_COLORS, QUADRANT_LABEL } from "./QuadrantMap";
import type { QuadrantLabel } from "../../types/assetWorkspace";

// The quadrant as a small tag, in the same colour as its map bubbles and summary card.
// The fill is a light tint of that colour with a solid dot, so the text stays readable
// on every quadrant colour in light and dark themes.
export const QuadrantTag = ({ quadrant }: { quadrant: QuadrantLabel | null }) => {
  if (quadrant === null) return <span style={{ opacity: 0.6 }}>—</span>;
  const color = QUADRANT_COLORS[quadrant];
  return (
    <span
      className="quadrant-tag"
      style={{ background: `color-mix(in srgb, ${color} 22%, transparent)`, borderColor: `color-mix(in srgb, ${color} 55%, transparent)` }}
    >
      <span className="quadrant-tag__dot" style={{ background: color }} />
      {QUADRANT_LABEL[quadrant]}
    </span>
  );
};
