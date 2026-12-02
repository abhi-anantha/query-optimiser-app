import { upsertAppSettings, type AppSettings } from "./appSettings";
import { requireAdmin } from "./adminAccess";
import { configFailure, errorCodeOf } from "./lib/configStore";

interface SetAppSettingsPayload {
  showAttributionTab?: boolean;
  /** R3 (O6): Extended trace ingest contracted (default false). */
  extendedTraceIngest?: boolean;
}

export default async function (payload: SetAppSettingsPayload = {}) {
  // Same real, server-side enforcement as setRateCard.function.ts — only app admins (by
  // user ID) may toggle Attribution-tab visibility for the whole tenant.
  const gate = await requireAdmin();
  if (gate.ok === false) return gate.failure;

  const input: Partial<AppSettings> = {};
  if (typeof payload?.showAttributionTab === "boolean") {
    input.showAttributionTab = payload.showAttributionTab;
  }
  if (typeof payload?.extendedTraceIngest === "boolean") {
    input.extendedTraceIngest = payload.extendedTraceIngest;
  }

  try {
    return { success: true, settings: await upsertAppSettings(input, gate.caller.id) };
  } catch (error) {
    // Enumerated code only (CONFLICT / IAM_WRITE_MISSING / STORE_UNAVAILABLE), no internal detail.
    return configFailure(errorCodeOf(error));
  }
}
