import { getCurrentUserDetails } from "@dynatrace-sdk/app-environment";

// getCurrentUserDetails() is documented as available "inside the Dynatrace JavaScript
// runtime" without distinguishing frontend vs. backend Functions, and returns this exact
// placeholder when that runtime isn't present rather than throwing. Functions run inside
// that same runtime, authenticated as the calling user (same OAuth-scoped identity every
// platform call in this app already relies on) — but this is the one place in the
// codebase that reads user identity server-side, so treat the placeholders (and any
// unexpected throw) as "unknown" and fail closed, not open.
const MISSING_EMAIL_PLACEHOLDER = "dt.missing.user.email";
const MISSING_ID_PLACEHOLDER = "dt.missing.user.id";

export interface CurrentUser {
  /** The Dynatrace user ID. Admin checks use only this (R1). */
  id: string;
  /** Lower-cased email, or null when unknown. Used only for display and the one-time
   * pending-admin match in api/adminAccess.ts. */
  email: string | null;
}

export function resolveCurrentUserEmail(): string | null {
  try {
    const { email } = getCurrentUserDetails();
    if (email && email !== MISSING_EMAIL_PLACEHOLDER) return email;
  } catch {
    // Fall through to null below.
  }
  return null;
}

/** The calling user's ID, or null when it is missing, blank or the runtime placeholder. */
export function resolveCurrentUserId(): string | null {
  try {
    const { id } = getCurrentUserDetails();
    if (typeof id === "string" && id.trim() && id !== MISSING_ID_PLACEHOLDER) return id.trim();
  } catch {
    // Fall through to null below.
  }
  return null;
}

/** The calling user, or null when the user ID can't be established (fail closed: every
 * admin check treats null as "not an admin"). */
export function resolveCurrentUser(): CurrentUser | null {
  const id = resolveCurrentUserId();
  if (!id) return null;
  const email = resolveCurrentUserEmail();
  return { id, email: email ? email.trim().toLowerCase() : null };
}
