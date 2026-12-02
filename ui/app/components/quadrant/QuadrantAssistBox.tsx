import React, { useEffect, useRef, useState } from "react";
import { functions } from "@dynatrace-sdk/app-utils";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Strong } from "@dynatrace/strato-components/typography";
import { Button } from "@dynatrace/strato-components/buttons";
import { MessageContainer, ProgressCircle } from "@dynatrace/strato-components/content";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { AiIcon } from "@dynatrace/strato-icons";
import type { AssetWorkspaceRowWithId } from "../assetWorkspace/AssetWorkspaceTable";
import type {
  AssistAssetType,
  GetRecommendationResult,
  PatternRecommendation,
  RecommendationRequest,
  RecommendationResponse,
} from "../../types/assistRecommendation";
import { TYPE } from "../../lib/typography";

// Q19-B — "Query-specific advice" box on the Quadrant details panel's Recommendations
// tab. Calls the `getRecommendation` App Function (api/getRecommendation.function.ts)
// only on an explicit click, with IDs only ({from, to, assetId, patternIndexes}).
//
// Stale responses: the parent keys this component by asset + scope, so a change of asset
// or focused pattern unmounts it, which aborts the in-flight request. Each request also
// carries a sequence number and is ignored if it is no longer the latest, or if the
// response's scope.assetId is not this asset.

/** Same list as api/lib/assistRecommendation.ts ASSIST_SUPPORTED_ASSET_TYPES. */
const ASSIST_SUPPORTED_ASSET_TYPES: readonly AssistAssetType[] = [
  "Dashboard",
  "Notebook",
  "Davis Anomaly Detector",
  "Workflow",
  "App",
  "Query API / Integration",
];
/** Backend limit on patternIndexes per request. */
const MAX_PATTERNS = 5;

const SUBDUED_STYLE: React.CSSProperties = { color: Colors.Text.Neutral.Subdued };
const NOTE_STYLE: React.CSSProperties = { ...TYPE.small, ...SUBDUED_STYLE };
const TEXT_STYLE: React.CSSProperties = { userSelect: "text", overflowWrap: "anywhere" };

const BOX_STYLE: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 10,
  padding: 12,
  borderRadius: 8,
  background: Colors.Background.Container.Primary.Default,
  border: `1px solid ${Colors.Border.Primary.Default}`,
  ...TEXT_STYLE,
};

const CARD_STYLE: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 6,
  padding: 10,
  borderRadius: 6,
  border: `1px solid ${Colors.Border.Neutral.Default}`,
};

const CODE_STYLE: React.CSSProperties = {
  margin: 0,
  padding: "6px 8px",
  borderRadius: 4,
  background: Colors.Background.Container.Neutral.Subdued,
  ...TYPE.codeSmall,
  whiteSpace: "pre-wrap",
  overflowWrap: "anywhere",
  userSelect: "text",
};

const LABEL_STYLE: React.CSSProperties = { ...TYPE.smallEmphasized, ...SUBDUED_STYLE };

const DEFAULT_ERROR_MESSAGE = "Assist didn't answer. Try again.";

type AssistState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error"; message: string; recoverable: boolean }
  | { status: "insufficient" }
  | { status: "answer"; response: RecommendationResponse };

export interface QuadrantAssistBoxProps {
  row: AssetWorkspaceRowWithId;
  /** Set when the panel arrived from a pattern's "See recommendation →". */
  focusedPatternIndex: number | null;
  /** The window the Quadrant data was computed for (quadrant.cohort.from / .to). */
  from: string;
  to: string;
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/** Reads the backend's {status: "error", error} body from a non-2xx response, if any. */
async function errorFromThrown(err: unknown): Promise<{ message: string; recoverable: boolean }> {
  const cause = (err as { cause?: unknown } | null)?.cause;
  if (cause instanceof Response) {
    try {
      const body = (await cause.json()) as Partial<GetRecommendationResult> | null;
      if (body && body.status === "error" && "error" in body && body.error) {
        return { message: body.error.message || DEFAULT_ERROR_MESSAGE, recoverable: body.error.recoverable !== false };
      }
    } catch {
      // Not a JSON error body — fall through to the generic message.
    }
  }
  return { message: DEFAULT_ERROR_MESSAGE, recoverable: true };
}

function RecommendationCard({ item }: { item: PatternRecommendation }) {
  // Open by default when there is an optimised query, so it is the first thing seen.
  const [guidanceOpen, setGuidanceOpen] = useState(Boolean(item.optimisedDql));
  const guidance = item.implementationGuidance ?? [];
  const considerations = item.materialConsiderations ?? [];
  const hasGuidance = guidance.length > 0 || considerations.length > 0 || Boolean(item.optimisedDql);
  return (
    <div style={CARD_STYLE}>
      <Strong>{item.title}</Strong>
      <span style={NOTE_STYLE}>
        Applies to {item.appliesToQueryCount.toLocaleString("en-US")}{" "}
        {item.appliesToQueryCount === 1 ? "query" : "queries"}
      </span>
      {item.description && <div>{item.description}</div>}
      <div>
        <Strong>Observed because:</Strong> {item.observedBasis}
      </div>
      {item.conceptualTransformation && (
        <Flex flexDirection="column" gap={2}>
          <span style={LABEL_STYLE}>Before</span>
          <pre style={CODE_STYLE}>{item.conceptualTransformation.before}</pre>
          <span style={LABEL_STYLE}>After</span>
          <pre style={CODE_STYLE}>{item.conceptualTransformation.after}</pre>
        </Flex>
      )}
      {hasGuidance && (
        <>
          <div>
            <Button size="condensed" onClick={() => setGuidanceOpen((open) => !open)} aria-expanded={guidanceOpen}>
              {guidanceOpen ? "Implementation guidance ▴" : "Implementation guidance ▾"}
            </Button>
          </div>
          {guidanceOpen && (
            <Flex flexDirection="column" gap={4}>
              {guidance.length > 0 && (
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {guidance.map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ul>
              )}
              {item.optimisedDql && (
                <>
                  <span style={LABEL_STYLE}>Optimised DQL (each change is marked // Fix:)</span>
                  <pre style={CODE_STYLE}>{item.optimisedDql}</pre>
                  <span style={NOTE_STYLE}>
                    Placeholders such as &lt;redacted-literal-1&gt; stand for values removed before asking: put your originals
                    back and check the query before you use it.
                  </span>
                </>
              )}
              {considerations.length > 0 && (
                <>
                  <span style={LABEL_STYLE}>Consider</span>
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {considerations.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                </>
              )}
            </Flex>
          )}
        </>
      )}
    </div>
  );
}

export function QuadrantAssistBox({ row, focusedPatternIndex, from, to }: QuadrantAssistBoxProps) {
  const [state, setState] = useState<AssistState>({ status: "idle" });
  const requestSeq = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  // Unmount (asset or scope change — the parent keys this component on both) aborts
  // the in-flight call and invalidates its sequence number.
  useEffect(
    () => () => {
      requestSeq.current += 1;
      abortRef.current?.abort();
    },
    []
  );

  const patterns = row.queryEvidencePatterns;
  const focusedPattern = focusedPatternIndex !== null ? patterns[focusedPatternIndex] : undefined;
  const supported = (ASSIST_SUPPORTED_ASSET_TYPES as readonly string[]).includes(row.assetType);
  const hasPatterns = patterns.length > 0;

  let patternIndexes: number[];
  let scopeText: string;
  if (focusedPattern && focusedPatternIndex !== null) {
    patternIndexes = [focusedPatternIndex];
    scopeText = `About pattern ${focusedPatternIndex + 1} (${focusedPattern.findingTypes.join(", ")})`;
  } else {
    const count = Math.min(MAX_PATTERNS, patterns.length);
    patternIndexes = Array.from({ length: count }, (_, i) => i);
    scopeText = `About this asset's top ${count} ${count === 1 ? "pattern" : "patterns"} by cost`;
  }

  const ask = async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++requestSeq.current;
    const isCurrent = () => seq === requestSeq.current && !controller.signal.aborted;
    setState({ status: "loading" });

    const request: RecommendationRequest = { from, to, assetId: row.id, patternIndexes };
    try {
      const response = await functions.call("getRecommendation", { data: request, abortSignal: controller.signal });
      const result = (await response.json()) as GetRecommendationResult;
      if (!isCurrent()) return;
      if (!result || typeof result !== "object") {
        setState({ status: "error", message: DEFAULT_ERROR_MESSAGE, recoverable: true });
      } else if (result.status === "error") {
        setState({
          status: "error",
          message: result.error?.message || DEFAULT_ERROR_MESSAGE,
          recoverable: result.error?.recoverable !== false,
        });
      } else if (result.scope?.assetId !== undefined && result.scope.assetId !== row.id) {
        // Never render an answer for another asset.
        setState({ status: "error", message: DEFAULT_ERROR_MESSAGE, recoverable: true });
      } else if (result.status === "insufficient_evidence") {
        setState({ status: "insufficient" });
      } else {
        setState({ status: "answer", response: result });
      }
    } catch (err) {
      if (!isCurrent()) return;
      const failure = await errorFromThrown(err);
      if (!isCurrent()) return;
      setState({ status: "error", ...failure });
    }
  };

  const canAsk = supported && hasPatterns;
  const buttonLabel =
    state.status === "loading" ? "Asking…" : state.status === "idle" || !canAsk ? "Ask Assist" : "Ask again";
  const buttonDisabled =
    !canAsk || state.status === "loading" || (state.status === "error" && !state.recoverable);

  let body: React.ReactNode;
  if (!supported) {
    body = (
      <span style={NOTE_STYLE}>
        Assist isn't available for {row.assetType} assets yet.
      </span>
    );
  } else if (!hasPatterns) {
    body = <span style={NOTE_STYLE}>There are no query patterns on this asset to send.</span>;
  } else if (state.status === "idle") {
    body = (
      <span style={NOTE_STYLE}>
        {scopeText}. It sends the DQL structure only. Literal values, comments, names and users are removed.
      </span>
    );
  } else if (state.status === "loading") {
    body = (
      <Flex alignItems="center" gap={8}>
        <ProgressCircle value="indeterminate" size="small" aria-label="Asking Dynatrace Assist" />
        <span style={NOTE_STYLE}>Asking Dynatrace Assist… {lowerFirst(scopeText)}</span>
      </Flex>
    );
  } else if (state.status === "error") {
    body = (
      <MessageContainer variant="critical">
        <MessageContainer.Title>Recommendation unavailable</MessageContainer.Title>
        <MessageContainer.Description>{state.message}</MessageContainer.Description>
      </MessageContainer>
    );
  } else if (state.status === "insufficient") {
    body = (
      <MessageContainer variant="warning">
        <MessageContainer.Title>Not enough evidence</MessageContainer.Title>
        <MessageContainer.Description>
          There isn't enough query-specific evidence to recommend a safe change for these patterns. The general
          guidance below still applies.
        </MessageContainer.Description>
      </MessageContainer>
    );
  } else {
    const { response } = state;
    const covered = response.scope?.coveredQueryCount ?? 0;
    body = (
      <>
        <span style={NOTE_STYLE}>
          {scopeText} · {covered.toLocaleString("en-US")} {covered === 1 ? "query" : "queries"} covered ·{" "}
          {response.status === "cached" ? "cached" : "just now"}
        </span>
        {response.summary && <div style={{ ...TYPE.base }}>{response.summary}</div>}
        {response.recommendations.map((item) => (
          <RecommendationCard key={item.recommendationId} item={item} />
        ))}
        <span style={NOTE_STYLE}>
          Review proposed changes against the actual queries before applying. Assist doesn't estimate savings.
        </span>
      </>
    );
  }

  return (
    <section style={BOX_STYLE} aria-label="Query-specific advice" aria-busy={state.status === "loading"}>
      <Flex justifyContent="space-between" alignItems="center" gap={8}>
        <span style={{ ...TYPE.baseEmphasized, color: Colors.Text.Neutral.Default }}>Query-specific advice</span>
        {/* Q20-B — no button for an asset type Assist doesn't support yet (Workflows,
            Query API / Integration): a plain "Not available yet" instead. */}
        {supported ? (
          <Button variant="emphasized" color="primary" disabled={buttonDisabled} onClick={() => void ask()}>
            <Button.Prefix>
              <AiIcon />
            </Button.Prefix>
            {buttonLabel}
          </Button>
        ) : (
          <span style={NOTE_STYLE}>Not available yet</span>
        )}
      </Flex>
      {body}
    </section>
  );
}
