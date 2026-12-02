// Mirrors the return shapes of api/getAdminAccess.function.ts / api/setAdminAccess.function.ts.
// Kept as plain local types rather than importing from api/ — same convention as
// types/rateCard.ts and types/appSettings.ts.

/** Enumerated error codes returned by the config write functions (api/lib/configStore.ts). */
export type ConfigErrorCode =
  | "NOT_SIGNED_IN"
  | "NOT_ADMIN"
  | "LAST_ADMIN"
  | "INVALID_INPUT"
  | "CONFLICT"
  | "IAM_WRITE_MISSING"
  | "STORE_UNAVAILABLE";

/** One listed admin (R1: keyed by user ID). */
export interface AdminEntryView {
  userId: string | null;
  /** Display only — always shown masked. */
  email: string | null;
  /** True until this person first uses the app and their user ID replaces the email. */
  pending: boolean;
  addedAt: string | null;
}

export interface ResolvedAdminAccess {
  admins: AdminEntryView[];
  currentUserEmail: string | null;
  isCurrentUserAdmin: boolean;
  /** True while the list is empty and the current user may add themselves as first admin. */
  bootstrapOpen: boolean;
  /** R2: the admin list is empty; the first person to pass Test connection (typed values) becomes the first admin. */
  firstAdminViaTestConnection?: boolean;
}

export interface SetAdminAccessResult {
  success: boolean;
  code?: ConfigErrorCode;
  message?: string;
  admins?: AdminEntryView[];
}
