import { addAdmin, removeAdmin, type AdminMutationResult } from "./adminAccess";
import { configFailure } from "./lib/configStore";

interface SetAdminAccessPayload {
  action?: "add" | "remove";
  /** add: the person's email (their own email resolves to their user ID; any other email is
   * stored as pending until that person first uses the app). remove: a pending entry's email. */
  email?: string;
  /** add/remove a confirmed admin by user ID. */
  userId?: string;
  /** remove a pending entry. */
  pendingEmail?: string;
}

// Every rule (admin check by user ID, last admin, self-bootstrap while the
// list is empty) is enforced server-side in api/adminAccess.ts. Errors are enumerated codes
// with a readable message, never internal detail.
export default async function (payload: SetAdminAccessPayload = {}): Promise<AdminMutationResult> {
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
  const email = str(payload?.email);
  const userId = str(payload?.userId);
  const pendingEmail = str(payload?.pendingEmail);

  if (payload?.action === "remove") {
    if (!userId && !pendingEmail && !email) return configFailure("INVALID_INPUT", "Choose an admin to remove.");
    return removeAdmin({ userId, pendingEmail, email });
  }
  if (!email && !userId) return configFailure("INVALID_INPUT", "Email is required.");
  return addAdmin({ email, userId });
}
