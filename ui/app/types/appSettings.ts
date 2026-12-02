// Mirrors the return shapes of api/getAppSettings.function.ts / api/setAppSettings.function.ts.
// Kept as plain local types rather than importing from api/ — same convention as
// types/rateCard.ts.

export interface AppSettings {
  showAttributionTab: boolean;
  /** R3 (O6): Extended trace ingest contracted (backend default false). No UI control yet. */
  extendedTraceIngest?: boolean;
}

export interface ResolvedAppSettings {
  settings: AppSettings;
  source: "default" | "document";
  documentId: string | null;
  updatedAt: string | null;
}

export interface SetAppSettingsResult {
  success: boolean;
  /** R1: enumerated error code (see types/adminAccess.ts ConfigErrorCode); `message` is its readable text. */
  code?: string;
  message?: string;
  settings?: ResolvedAppSettings;
}
