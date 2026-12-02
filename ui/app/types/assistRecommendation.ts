// Mirrors the request/response contract of api/getRecommendation.function.ts (defined in
// api/lib/assistRecommendation.ts — keep the two in sync). Kept as plain local types
// rather than importing from api/ — the UI bundle and the App Function sandbox are
// different runtimes/tsconfigs (same convention as types/assetWorkspace.ts).
//
// Ask Assist is offered only for these assetType values; at most 5 patternIndexes per
// request (the backend de-duplicates and rejects more with "selection_limit_exceeded").

export type AssistAssetType =
  | "Dashboard"
  | "Notebook"
  | "Davis Anomaly Detector"
  | "Workflow"
  | "App"
  | "Query API / Integration";

export interface RecommendationRequest {
  /** ISO-8601, same absolute range sent to every other function. */
  from: string;
  to: string;
  /** `row.documentId || \`not-attributable:${row.sourceContext}\`` */
  assetId: string;
  /** Indexes into the asset row's queryEvidencePatterns; integers >= 0, at most 5. */
  patternIndexes: number[];
}

export type RecommendationStatus = "generated" | "cached" | "insufficient_evidence";

export interface PatternRecommendation {
  recommendationId: string;
  patternIndexes: number[];
  title: string;
  description: string;
  appliesToQueryCount: number;
  observedBasis: string;
  conceptualTransformation?: { before: string; after: string };
  implementationGuidance?: string[];
  /** The pattern's DQL rewritten to fix its flagged checks; literals stay redacted placeholders. */
  optimisedDql?: string;
  materialConsiderations?: string[];
}

export interface RecommendationScope {
  assetType: AssistAssetType;
  assetId: string;
  from: string;
  to: string;
  patternIndexes: number[];
  coveredQueryCount: number;
}

export interface RecommendationResponse {
  recommendationId: string;
  status: RecommendationStatus;
  scope: RecommendationScope;
  summary: string;
  recommendations: PatternRecommendation[];
  evidenceSummary: {
    queriesCovered: number;
    representativeShapesAnalyzed: number;
    observed: string[];
    unavailable: string[];
  };
  generatedAt?: string;
}

export type RecommendationErrorCode =
  | "invalid_request"
  | "invalid_timeframe"
  | "invalid_selection"
  | "selection_limit_exceeded"
  | "asset_not_found"
  | "not_supported"
  | "pattern_not_found"
  | "evidence_unavailable"
  | "evidence_too_large"
  | "assist_timeout"
  | "assist_unavailable";

export interface RecommendationErrorResponse {
  status: "error";
  error: {
    code: RecommendationErrorCode;
    message: string;
    recoverable: boolean;
  };
}

/** Discriminate on `status === "error"`. */
export type GetRecommendationResult = RecommendationResponse | RecommendationErrorResponse;
