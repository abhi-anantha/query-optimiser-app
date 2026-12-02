import { copilotClient } from "@dynatrace-sdk/client-davis-copilot";
import { buildAssetWorkspaceFindingsOnly } from "./assetWorkspaceSummary.function";
import { computeDocumentCostCensus } from "./lib/documentCostCensus";
import { computeContextCostCensus, DAVIS_CLASS_KEY } from "./lib/contextCostCensus";
import {
  ASSIST_REQUEST_TEXT,
  assistResponseText,
  prepareEvidenceForAssist,
  recommend,
  type AssetCostFigures,
  type GetRecommendationResult,
} from "./lib/assistRecommendation";

// Quadrant Build Plan Q19-A — the only App Function that invokes Dynatrace Assist
// (Davis CoPilot), and only on an explicit user click. Request: {from, to, assetId,
// patternIndexes} (IDs only). Response: GetRecommendationResult — a RecommendationResponse
// (status generated / cached / insufficient_evidence) or {status: "error", error}.
// See api/lib/assistRecommendation.ts for validation, sanitising, cache and output rules.
//
// Evidence is re-derived here, never taken from the browser:
// - Patterns: the Asset Workspace FAST path, i.e. the findings-only builder, which is
//   buildAssetWorkspace with includeCensus = false. It runs the same finding-attribution code as the
//   full path, so queryEvidencePatterns (order, tileMatch) are identical to what the UI
//   shows, without the two cost censuses.
// - Actual cost / billed GiB: for a Dashboard / Notebook, the existing document cost
//   census, restricted to the asset's app type AND (Q20-P) to this one document — the same
//   queries narrowed to it, so the figures equal that asset's row in the full census,
//   without pricing every other document. Q20-B: for the Davis anomaly detectors asset,
//   the context cost census's figure for its key — the same number the Quadrant plots.
//   Only the two numbers go to Assist (with the asset type); never a name or a user.
//   Run after the fast path, once the asset has been validated. An incomplete or missing
//   measurement is sent as "unavailable", never as a number.

async function loadAssetCost(
  row: { documentId: string; assetType: string },
  timeframe: { from: string; to: string }
): Promise<AssetCostFigures | null> {
  if (!row.documentId && row.assetType === "Davis Anomaly Detector") {
    // A failed census rejects; resolveAssistEvidence then sends cost as unavailable.
    const census = await computeContextCostCensus(timeframe);
    const billed = census.byClassKey.get(DAVIS_CLASS_KEY);
    return billed
      ? { actualAssetCostUsd: billed.billedCostUsd, actualBilledGiB: billed.billedBytes / 1073741824 }
      : null;
  }
  if (!row.documentId || (row.assetType !== "Dashboard" && row.assetType !== "Notebook")) return null;
  const census = await computeDocumentCostCensus(
    timeframe,
    row.assetType === "Notebook" ? "notebook" : "dashboard",
    row.documentId
  );
  let match: AssetCostFigures | null = null;
  for (const censusRow of census.rows) {
    if (censusRow.documentId !== row.documentId) continue;
    // Same last-write-wins as buildAssetWorkspace's census seeding loop.
    match = censusRow.costIncomplete ? null : { actualAssetCostUsd: censusRow.billedUsd, actualBilledGiB: censusRow.billedGiB };
  }
  return match;
}

export default async function (payload: unknown = undefined): Promise<GetRecommendationResult> {
  return recommend(payload, {
    loadRows: async (timeframe) => (await buildAssetWorkspaceFindingsOnly(timeframe)).rows,
    loadAssetCost,
    invokeAssist: async (instruction, evidence, signal) => {
      const preparedEvidence = prepareEvidenceForAssist(evidence);
      const response = await copilotClient.recommenderConversation({
        abortSignal: signal,
        body: {
          text: ASSIST_REQUEST_TEXT,
          context: [
            { type: "instruction", value: instruction },
            { type: "supplementary", value: JSON.stringify(preparedEvidence) },
            { type: "document-retrieval", value: "disabled" },
          ],
          annotations: { origin: "Query Optimiser" },
        },
      });
      return assistResponseText(response);
    },
  });
}
