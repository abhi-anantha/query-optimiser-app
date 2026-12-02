// Which state the Prioritise / Quadrant page shows, decided in one place.
//
// The page used to show "Not enough variation to show a map" whenever the cost axes had no
// spread. That is also what a failed cost census produces: every asset whose price could not be
// read is left off the map, so what remains has no spread. The message then blamed the
// customer's data for a backend failure (seen at 14 days on a large tenant). A response the
// backend marks `incomplete` is therefore reported as a failure to finish pricing, with a retry,
// and the "not enough variation" message is kept for a response that is complete.

export type QuadrantViewState =
  | "error" // the call itself failed
  | "loading" // no response yet
  | "incomplete" // the response is degenerate AND the backend could not finish pricing
  | "degenerate" // the response is complete and genuinely has no spread to map
  | "ready"; // a map can be drawn

export interface QuadrantViewInput {
  hasError: boolean;
  hasData: boolean;
  /** The backend marked the response incomplete (a finding type or cost census failed after retry). */
  incomplete: boolean;
  /** Fewer than two scored assets, or an axis with no spread. */
  degenerate: boolean;
}

export function quadrantViewState({ hasError, hasData, incomplete, degenerate }: QuadrantViewInput): QuadrantViewState {
  if (hasError) return "error";
  if (!hasData) return "loading";
  if (degenerate) return incomplete ? "incomplete" : "degenerate";
  // Incomplete but still mappable: the map is drawn and its own disclosures name the assets left off
  // (QuadrantDisclosures); a later phase retries until the response is complete.
  return "ready";
}
