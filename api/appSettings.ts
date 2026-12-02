import {
  CONFIG_SCHEMA_IDS,
  ConfigStoreError,
  isStoreWritable,
  loadConfig,
  writeConfig,
} from "./lib/configStore";

// App-wide settings, kept apart from the rate card so the two concerns (billing rates vs.
// tab visibility) don't share a schema. R1: stored in the shared App Settings object
// (schema `app-settings`, read by every user) instead of the owner's private document; the
// old document is read only for the one-time migration (see api/lib/configStore.ts).
export const APP_SETTINGS_DOCUMENT_ID = "query-optimiser-app-settings-default";

export interface AppSettings {
  // Requested directly by the user: the Attribution tab is hidden by default and can
  // only be turned on via a toggle on the Rate Card Validation (admin) tab.
  showAttributionTab: boolean;
  // R3 (O6): "Extended trace ingest" contracted. Off (the default, and the confirmed state of
  // test tenant): Full-Stack adaptive traces are included. On: adaptive trace volume above the
  // Full-Stack included volume (per 15-minute slot) is billable as Traces ingest
  // (api/lib/ingestBillable.ts).
  extendedTraceIngest: boolean;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  showAttributionTab: false,
  extendedTraceIngest: false,
};

export interface ResolvedAppSettings {
  settings: AppSettings;
  /** "document" = saved settings are in effect (name kept for the UI; since R1 it is the
   * shared App Settings object, not a document). */
  source: "default" | "document";
  /** The App Settings object ID (or the old document ID while served read-only from it). */
  documentId: string | null;
  updatedAt: string | null;
}

interface StoredAppSettingsValue {
  showAttributionTab?: boolean;
  extendedTraceIngest?: boolean | null;
  updatedAt?: string | null;
  updatedBy?: string | null;
}

/** One-time migration: old document content -> stored value, kept identical. */
export function appSettingsFromLegacy(content: unknown): StoredAppSettingsValue | null {
  if (!content || typeof content !== "object") return null;
  const parsed = content as Partial<AppSettings> & { updatedAt?: unknown };
  return {
    showAttributionTab:
      typeof parsed.showAttributionTab === "boolean"
        ? parsed.showAttributionTab
        : DEFAULT_APP_SETTINGS.showAttributionTab,
    extendedTraceIngest:
      typeof parsed.extendedTraceIngest === "boolean"
        ? parsed.extendedTraceIngest
        : DEFAULT_APP_SETTINGS.extendedTraceIngest,
    updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : null,
    updatedBy: null,
  };
}

async function loadAppSettings() {
  return loadConfig<StoredAppSettingsValue>({
    schemaId: CONFIG_SCHEMA_IDS.appSettings,
    legacyDocumentId: APP_SETTINGS_DOCUMENT_ID,
    fromLegacy: (content) => appSettingsFromLegacy(content),
  });
}

function toResolved(loaded: Awaited<ReturnType<typeof loadAppSettings>>): ResolvedAppSettings {
  if (!loaded.value) {
    return { settings: DEFAULT_APP_SETTINGS, source: "default", documentId: null, updatedAt: null };
  }
  const value = loaded.value;
  return {
    settings: {
      showAttributionTab:
        typeof value.showAttributionTab === "boolean"
          ? value.showAttributionTab
          : DEFAULT_APP_SETTINGS.showAttributionTab,
      extendedTraceIngest:
        typeof value.extendedTraceIngest === "boolean"
          ? value.extendedTraceIngest
          : DEFAULT_APP_SETTINGS.extendedTraceIngest,
    },
    source: "document",
    documentId: loaded.status === "stored" ? loaded.stored.objectId : APP_SETTINGS_DOCUMENT_ID,
    updatedAt: value.updatedAt ?? new Date().toISOString(),
  };
}

export async function resolveAppSettings(): Promise<ResolvedAppSettings> {
  try {
    return toResolved(await loadAppSettings());
  } catch {
    return { settings: DEFAULT_APP_SETTINGS, source: "default", documentId: null, updatedAt: null };
  }
}

/** Writes the settings. Callers must have passed the server-side admin check
 * (api/setAppSettings.function.ts). Throws ConfigStoreError (CONFLICT / IAM_WRITE_MISSING /
 * STORE_UNAVAILABLE). */
export async function upsertAppSettings(
  input: Partial<AppSettings>,
  updatedBy: string | null = null
): Promise<ResolvedAppSettings> {
  const loaded = await loadAppSettings();
  if (!isStoreWritable(loaded)) throw new ConfigStoreError("STORE_UNAVAILABLE");
  const current = toResolved(loaded);
  const value: StoredAppSettingsValue = {
    showAttributionTab: input.showAttributionTab ?? current.settings.showAttributionTab,
    extendedTraceIngest: input.extendedTraceIngest ?? current.settings.extendedTraceIngest,
    updatedAt: new Date().toISOString(),
    updatedBy,
  };
  await writeConfig(CONFIG_SCHEMA_IDS.appSettings, value as Record<string, unknown>, loaded.stored);
  return resolveAppSettings();
}
