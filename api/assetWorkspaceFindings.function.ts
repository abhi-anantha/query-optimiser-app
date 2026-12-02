import { timeframeInputFailure } from "./lib/dql";
import type { InvalidInputFailure } from "./lib/inputValidation";
import { buildAssetWorkspaceFindingsOnly } from "./assetWorkspaceSummary.function";
import type { AssetWorkspaceSummaryResult } from "./assetWorkspaceSummary.function";

// Phase 27d, Part B2 — the fast Asset Workspace endpoint: finding-type data only, no
// document/integration cost census. Real, live-confirmed critical-path finding: the
// primary "Assets needing attention" section's own content (recommendation counts,
// byType breakdown, query evidence) never depended on either census — only the "Actual
// Asset Cost" column and the secondary section's existence do. This endpoint lets the
// UI render the primary section in real ~4s instead of the full ~9-12s, while
// `assetWorkspaceSummary` (unchanged) loads the complete, cost-inclusive data in the
// background — see ui/app/pages/AssetWorkspace.tsx's own comment for how the two are
// combined.
export default async function (payload: unknown = undefined): Promise<AssetWorkspaceSummaryResult | InvalidInputFailure> {
  // R10 bug #25: bad input gets INVALID_INPUT before any query (api/lib/inputValidation.ts).
  const invalidInput = timeframeInputFailure(payload);
  if (invalidInput) return invalidInput;
  return buildAssetWorkspaceFindingsOnly(payload);
}
