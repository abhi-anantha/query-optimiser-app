import { isBootstrapOpen, isFirstAdminTestOpen, resolveAdminContext, toViews, type AdminEntryView } from "./adminAccess";
import { maskEmail } from "./lib/maskEmail";

export interface GetAdminAccessResult {
  /** Listed admins. Emails are display-only: full for an
   * admin caller (who manages the list), masked with maskEmail for anyone else (R10, user
   * decision 2026-11-02). The UI masks them again for display; maskEmail is idempotent. */
  admins: AdminEntryView[];
  currentUserEmail: string | null;
  /** Server-side result of the user-ID check (a confirmed list entry). */
  isCurrentUserAdmin: boolean;
  /** R1 self-add while the list is empty. Always false since R2
   * (ALLOW_EMPTY_LIST_SELF_BOOTSTRAP = false in api/adminAccess.ts). */
  bootstrapOpen: boolean;
  /** R2 (O1): true while the stored list is empty and the caller is not an admin. The caller
   * may run testRateCardConnection with typed-in values; success makes them the first admin. */
  firstAdminViaTestConnection: boolean;
}

/** The admin list as a non-admin sees it: every email masked (user ID, pending, addedAt kept). */
function maskedViews(views: AdminEntryView[]): AdminEntryView[] {
  return views.map((view) => ({ ...view, email: view.email ? maskEmail(view.email) : view.email }));
}

export default async function (): Promise<GetAdminAccessResult> {
  try {
    // Also runs the one-time migration and the pending-email upgrade (api/adminAccess.ts).
    const context = await resolveAdminContext();
    return {
      admins: context.isAdmin ? toViews(context.entries) : maskedViews(toViews(context.entries)),
      currentUserEmail: context.caller?.email ?? null,
      isCurrentUserAdmin: context.isAdmin,
      bootstrapOpen: isBootstrapOpen(context),
      firstAdminViaTestConnection: isFirstAdminTestOpen(context),
    };
  } catch {
    return { admins: [], currentUserEmail: null, isCurrentUserAdmin: false, bootstrapOpen: false, firstAdminViaTestConnection: false };
  }
}
