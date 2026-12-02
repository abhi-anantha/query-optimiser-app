// Phase 26c — real integration identity resolution for the generic "workflow / query
// API / other" fallback context (assetWorkspaceSummary.function.ts's classifyAssetType
// "Query API / Integration" bucket). Live investigation (Phase 19, deepened here)
// confirmed `client.client_context` is the one field that carries a real caller
// identity for this specific bucket — either a JSON blob emitted by the dtctl CLI
// (`{"app":"dtctl","version":"...","agent":"..."}`) or a plain string emitted by other
// integrations (a `dynatrace-mcp-server/vX.Y.Z (platform)` version string, or the fixed
// `jetbrains-ide-dql-plugin` string). `query_pool` is always "API" for every row in this
// bucket (confirmed live) and therefore cannot distinguish one integration from
// another — it is not usable as an identity field, only as the signal that confirmed
// this bucket is genuinely API/tool-driven in the first place (Phase 19).
export const UNATTRIBUTED_QUERY_API_LABEL = "Unattributed query activity";
export const UNATTRIBUTED_QUERY_API_EXPLANATION =
  "These executions carry no client.client_context value, so no integration or tool " +
  "identity can be recovered from the data available. A real, confirmed gap in what " +
  "this tenant's data provides for these executions, not a bug in this app.";

function tryParseJson(value: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Resolves a raw `client.client_context` value to a real, honest integration label.
 * Every branch below corresponds to a value genuinely observed in this tenant's data
 * (Phase 26c investigation) — an unrecognized future value is returned verbatim
 * (trimmed), never mapped to an invented friendly name. Returns "" for an empty/null
 * value — callers use UNATTRIBUTED_QUERY_API_LABEL for that case. */
export function resolveIntegrationIdentity(rawClientContext: string): string {
  const value = (rawClientContext || "").trim();
  if (!value) return "";

  const parsed = tryParseJson(value);
  if (parsed) {
    const app = typeof parsed["app"] === "string" ? parsed["app"] : "";
    if (app === "dtctl") return "dtctl CLI";
    return app || value;
  }

  if (value.startsWith("dynatrace-mcp-server")) return "dynatrace-mcp-server";
  if (value === "jetbrains-ide-dql-plugin") return "JetBrains IDE plugin";
  return value;
}
