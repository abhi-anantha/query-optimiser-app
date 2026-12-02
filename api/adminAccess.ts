import {
  CONFIG_SCHEMA_IDS,
  ConfigStoreError,
  configFailure,
  errorCodeOf,
  isStoreWritable,
  loadConfig,
  writeConfig,
  type ConfigFailure,
  type LoadedConfig,
} from "./lib/configStore";
import { resolveCurrentUser, type CurrentUser } from "./lib/currentUser";

// R1 — the admin list, keyed by Dynatrace user ID (Redesign Build Plan U9/U14, PHASE R1).
//
// Storage: the shared App Settings object (schema `admin-access`, see api/lib/configStore.ts),
// readable by every app user. It replaces the owner's private document (F1), which is read
// only for the one-time migration and left in place.
//
// Who is an admin (checked on the server, by user ID only): every entry in this
// installation's stored list that has a `userId`. Nothing else. The app has no built-in
// admin and no hardcoded user or environment ID (issue #31). A new installation starts
// with an empty list; its first admin is the first signed-in user whose rate-card "Test
// connection" succeeds (isFirstAdminTestOpen / bootstrapFirstAdminIfEmpty below).
// A missing / placeholder user ID is never an admin (fail closed, api/lib/currentUser.ts).
//
// Pending entries: the app has no user-directory lookup (U9), so an admin added by email
// whose user ID is unknown is stored as `{ pendingEmail }`. The first time that person calls
// a function that loads the admin list (getAdminAccess on app load, or any admin-gated
// write), and their own email equals `pendingEmail`, the entry is upgraded in the store to
// their `userId` and `pendingEmail` is cleared. The email is used only for that one-time
// match; a pending entry grants nothing until the upgrade write succeeds. The migration
// produces such entries for every old email except the owner's (whose ID is the caller's).
//
// Effective admin = in this list AND tenant IAM `app-settings:objects:write`
// for this app: app functions write as the calling user, so a listed admin without IAM
// write gets IAM_WRITE_MISSING on save.

// The old private document (F1). Read only by the one-time migration; never written.
export const ADMIN_ACCESS_DOCUMENT_ID = "query-optimiser-admin-access-default";

/**
 * R1 allowed a signed-in user to add THEMSELVES while the stored list is empty. R2 (O1)
 * replaces that: the first admin is the first user whose "Test connection" succeeds
 * (api/testRateCardConnection.function.ts → bootstrapFirstAdminIfEmpty), which proves they
 * hold the account OAuth client. Kept as a switch so the old path stays closed and testable.
 */
export const ALLOW_EMPTY_LIST_SELF_BOOTSTRAP = false;

export interface AdminEntry {
  /** Set for a confirmed admin. Exactly one of userId / pendingEmail is set. */
  userId: string | null;
  /** Lower-cased email awaiting its one-time match (see header). */
  pendingEmail: string | null;
  /** Display only (masked in the UI). Never used for an admin check. */
  email: string | null;
  addedBy: string | null;
  addedAt: string | null;
}

export interface AdminAccessValue {
  admins: AdminEntry[];
  updatedAt?: string | null;
  updatedBy?: string | null;
}

/** What getAdminAccess returns per listed admin. */
export interface AdminEntryView {
  userId: string | null;
  email: string | null;
  pending: boolean;
  addedAt: string | null;
}

export type AdminMutationResult =
  | { success: true; admins: AdminEntryView[] }
  | (ConfigFailure & { admins?: AdminEntryView[] });

// ---------------------------------------------------------------------------------------
// Pure rules

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  const e = normalizeEmail(email);
  return e.length >= 3 && e.length <= 320 && /^[^\s@]+@[^\s@]+$/.test(e);
}

/** The server-side admin check. Pending entries never count. */
export function isAdminIn(entries: readonly AdminEntry[], userId: string | null | undefined): boolean {
  if (!userId) return false;
  return entries.some((e) => e.userId === userId);
}

/** Confirmed listed admins (entries with a userId); the last-admin rule counts these. */
export function countRemovableAdmins(entries: readonly AdminEntry[]): number {
  return entries.filter((e) => !!e.userId).length;
}

function sanitizeEntry(raw: unknown): AdminEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const userId = str(r.userId);
  const pendingEmail = userId ? null : str(r.pendingEmail);
  if (!userId && !pendingEmail) return null;
  const email = str(r.email);
  return {
    userId,
    pendingEmail: pendingEmail ? normalizeEmail(pendingEmail) : null,
    email: email ? normalizeEmail(email) : null,
    addedBy: str(r.addedBy),
    addedAt: str(r.addedAt),
  };
}

export function entriesOf(value: Partial<AdminAccessValue> | null | undefined): AdminEntry[] {
  const list = Array.isArray(value?.admins) ? value.admins : [];
  return list.map(sanitizeEntry).filter((e): e is AdminEntry => e !== null);
}

/**
 * One-time migration: old `{ adminEmails }` -> entries. The owner's own email maps to the
 * caller's (= owner's) user ID; every other email becomes a pending entry. List membership
 * is kept exactly (no one added, no one dropped). Returns null when the old content has no
 * admin list (nothing to migrate).
 */
export function adminAccessFromLegacy(content: unknown, owner: CurrentUser): AdminAccessValue | null {
  if (!content || typeof content !== "object") return null;
  const parsed = content as { adminEmails?: unknown; updatedAt?: unknown };
  if (!Array.isArray(parsed.adminEmails)) return null;
  const addedAt = typeof parsed.updatedAt === "string" ? parsed.updatedAt : null;
  const seen = new Set<string>();
  const admins: AdminEntry[] = [];
  for (const raw of parsed.adminEmails) {
    if (typeof raw !== "string") continue;
    const email = normalizeEmail(raw);
    if (!email || seen.has(email)) continue;
    seen.add(email);
    const isOwner = owner.email !== null && email === owner.email;
    admins.push({
      userId: isOwner ? owner.id : null,
      pendingEmail: isOwner ? null : email,
      email,
      addedBy: owner.id,
      addedAt,
    });
  }
  return { admins, updatedAt: addedAt, updatedBy: owner.id };
}

/** Returns the upgraded list when the caller matches a pending entry, else null. */
export function applyPendingUpgrade(entries: readonly AdminEntry[], caller: CurrentUser): AdminEntry[] | null {
  if (!caller.email) return null;
  const index = entries.findIndex((e) => !e.userId && e.pendingEmail === caller.email);
  if (index < 0) return null;
  const alreadyListed = entries.some((e) => e.userId === caller.id);
  const next = entries.slice();
  if (alreadyListed) {
    next.splice(index, 1);
  } else {
    next[index] = { ...entries[index], userId: caller.id, pendingEmail: null, email: entries[index].email ?? caller.email };
  }
  return next;
}

export type AddTarget = { email?: string | null; userId?: string | null };

/** Decides an add. `bootstrapAllowed` = the stored list is empty and self-bootstrap is on. */
export function planAdd(
  entries: readonly AdminEntry[],
  target: AddTarget,
  caller: CurrentUser,
  now: string,
  bootstrapAllowed: boolean
): { ok: true; entries: AdminEntry[] } | { ok: false; code: "NOT_ADMIN" | "INVALID_INPUT" } {
  const userId = typeof target.userId === "string" && target.userId.trim() ? target.userId.trim() : null;
  const email = typeof target.email === "string" && target.email.trim() ? normalizeEmail(target.email) : null;
  if (userId && userId.length > 128) return { ok: false, code: "INVALID_INPUT" };
  if (email && !isValidEmail(email)) return { ok: false, code: "INVALID_INPUT" };
  if (!userId && !email) return { ok: false, code: "INVALID_INPUT" };

  // The caller's own email resolves to the caller's own user ID.
  const resolvedId = userId ?? (email && caller.email && email === caller.email ? caller.id : null);
  const isSelf = resolvedId === caller.id;

  if (!isAdminIn(entries, caller.id) && !(bootstrapAllowed && isSelf)) return { ok: false, code: "NOT_ADMIN" };

  // Already an admin (listed, or pending under the same email): nothing to do.
  if (resolvedId && entries.some((e) => e.userId === resolvedId)) return { ok: true, entries: entries.slice() };
  if (!resolvedId && email && entries.some((e) => e.pendingEmail === email || (e.email === email && !!e.userId))) {
    return { ok: true, entries: entries.slice() };
  }

  const entry: AdminEntry = resolvedId
    ? { userId: resolvedId, pendingEmail: null, email, addedBy: caller.id, addedAt: now }
    : { userId: null, pendingEmail: email, email, addedBy: caller.id, addedAt: now };
  // A pending entry for the same email is replaced by the confirmed one.
  const rest = resolvedId && email ? entries.filter((e) => e.pendingEmail !== email) : entries.slice();
  return { ok: true, entries: [...rest, entry] };
}

export type RemoveTarget = { userId?: string | null; pendingEmail?: string | null; email?: string | null };

/** Decides a remove. The last confirmed listed admin can't be removed. */
export function planRemove(
  entries: readonly AdminEntry[],
  target: RemoveTarget,
  caller: CurrentUser
): { ok: true; entries: AdminEntry[] } | { ok: false; code: "NOT_ADMIN" | "INVALID_INPUT" | "LAST_ADMIN" } {
  if (!isAdminIn(entries, caller.id)) return { ok: false, code: "NOT_ADMIN" };
  const userId = typeof target.userId === "string" && target.userId.trim() ? target.userId.trim() : null;
  const pendingRaw = target.pendingEmail ?? (userId ? null : target.email);
  const pendingEmail = typeof pendingRaw === "string" && pendingRaw.trim() ? normalizeEmail(pendingRaw) : null;
  if (!userId && !pendingEmail) return { ok: false, code: "INVALID_INPUT" };

  if (userId) {
    if (!entries.some((e) => e.userId === userId)) return { ok: true, entries: entries.slice() };
    if (countRemovableAdmins(entries) <= 1) return { ok: false, code: "LAST_ADMIN" };
    return { ok: true, entries: entries.filter((e) => e.userId !== userId) };
  }
  return { ok: true, entries: entries.filter((e) => e.userId || e.pendingEmail !== pendingEmail) };
}

export function toViews(entries: readonly AdminEntry[]): AdminEntryView[] {
  return entries.map((e) => ({ userId: e.userId, email: e.email ?? e.pendingEmail, pending: !e.userId, addedAt: e.addedAt }));
}

// ---------------------------------------------------------------------------------------
// Store access

async function loadAdminAccess(): Promise<LoadedConfig<AdminAccessValue>> {
  return loadConfig<AdminAccessValue>({
    schemaId: CONFIG_SCHEMA_IDS.adminAccess,
    legacyDocumentId: ADMIN_ACCESS_DOCUMENT_ID,
    fromLegacy: (content, owner) => adminAccessFromLegacy(content, owner),
  });
}

async function persist(entries: AdminEntry[], loaded: LoadedConfig<AdminAccessValue>, caller: CurrentUser): Promise<void> {
  const value: AdminAccessValue = { admins: entries, updatedAt: new Date().toISOString(), updatedBy: caller.id };
  await writeConfig(CONFIG_SCHEMA_IDS.adminAccess, value as unknown as Record<string, unknown>, loaded.stored);
}

export interface AdminContext {
  caller: CurrentUser | null;
  loaded: LoadedConfig<AdminAccessValue>;
  entries: AdminEntry[];
  isAdmin: boolean;
}

/**
 * Loads the list for the calling user, applying the one-time pending-email upgrade when it
 * matches (a store write; if it fails, the entry simply stays pending and grants nothing).
 */
export async function resolveAdminContext(): Promise<AdminContext> {
  const caller = resolveCurrentUser();
  let loaded = await loadAdminAccess();
  let entries = entriesOf(loaded.value);

  if (caller && loaded.status === "stored") {
    const upgraded = applyPendingUpgrade(entries, caller);
    if (upgraded) {
      try {
        await persist(upgraded, loaded, caller);
        loaded = await loadAdminAccess();
        entries = entriesOf(loaded.value);
      } catch {
        // Stays pending (e.g. IAM write missing, or a concurrent change): no admin rights.
      }
    }
  }

  return { caller, loaded, entries, isAdmin: !!caller && isAdminIn(entries, caller.id) };
}

/** True while an empty stored list still allows a signed-in user to add themselves. */
export function isBootstrapOpen(context: AdminContext): boolean {
  return (
    ALLOW_EMPTY_LIST_SELF_BOOTSTRAP &&
    !!context.caller &&
    (context.loaded.status === "stored" || context.loaded.status === "empty") &&
    context.entries.length === 0
  );
}

/**
 * R2 (O1): true while the stored list is empty (no entries at all, pending ones included)
 * and the signed-in caller is not an admin. Such a caller may run testRateCardConnection with
 * the values they type in; a successful test makes them the first admin. Fails closed when
 * the store can't be read.
 */
export function isFirstAdminTestOpen(context: AdminContext): boolean {
  return (
    !!context.caller &&
    !context.isAdmin &&
    (context.loaded.status === "stored" || context.loaded.status === "empty") &&
    context.entries.length === 0
  );
}

/**
 * The server-side gate for every config write (setRateCard, setAppSettings, setAdminAccess,
 * and R2's fetch). Fails closed: unknown user -> NOT_SIGNED_IN; otherwise NOT_ADMIN.
 */
export async function requireAdmin(): Promise<{ ok: true; caller: CurrentUser } | { ok: false; failure: ConfigFailure }> {
  const context = await resolveAdminContext();
  if (!context.caller) return { ok: false, failure: configFailure("NOT_SIGNED_IN") };
  if (!context.isAdmin) return { ok: false, failure: configFailure("NOT_ADMIN") };
  return { ok: true, caller: context.caller };
}

export async function addAdmin(target: AddTarget): Promise<AdminMutationResult> {
  try {
    const context = await resolveAdminContext();
    if (!context.caller) return configFailure("NOT_SIGNED_IN");
    if (!isStoreWritable(context.loaded)) return configFailure("STORE_UNAVAILABLE");
    const plan = planAdd(context.entries, target, context.caller, new Date().toISOString(), isBootstrapOpen(context));
    if (plan.ok === false) {
      return plan.code === "INVALID_INPUT" ? configFailure("INVALID_INPUT", "Enter a valid email address.") : configFailure(plan.code);
    }
    if (!sameEntries(plan.entries, context.entries)) await persist(plan.entries, context.loaded, context.caller);
    return { success: true, admins: toViews(plan.entries) };
  } catch (error) {
    return configFailure(errorCodeOf(error));
  }
}

export async function removeAdmin(target: RemoveTarget): Promise<AdminMutationResult> {
  try {
    const context = await resolveAdminContext();
    if (!context.caller) return configFailure("NOT_SIGNED_IN");
    if (!context.isAdmin) return configFailure("NOT_ADMIN");
    if (!isStoreWritable(context.loaded)) return configFailure("STORE_UNAVAILABLE");
    const plan = planRemove(context.entries, target, context.caller);
    if (plan.ok === false) return configFailure(plan.code);
    // Optimistic locking: the last-admin rule above was checked against the version read;
    // a concurrent change fails as CONFLICT instead of leaving zero admins.
    if (!sameEntries(plan.entries, context.entries)) await persist(plan.entries, context.loaded, context.caller);
    return { success: true, admins: toViews(plan.entries) };
  } catch (error) {
    return configFailure(errorCodeOf(error));
  }
}

/**
 * For R2's "Test connection" (O1): makes `userId` the first admin when the stored list is
 * empty. Returns `bootstrapped: false` (no write) when the list already has entries.
 */
export async function bootstrapFirstAdminIfEmpty(
  userId: string,
  email: string | null
): Promise<{ success: true; bootstrapped: boolean } | ConfigFailure> {
  if (typeof userId !== "string" || !userId.trim() || userId.trim() === "dt.missing.user.id") {
    return configFailure("NOT_SIGNED_IN");
  }
  try {
    const loaded = await loadAdminAccess();
    if (loaded.status !== "stored" && loaded.status !== "empty") return configFailure("STORE_UNAVAILABLE");
    if (entriesOf(loaded.value).length > 0) return { success: true, bootstrapped: false };
    const id = userId.trim();
    const normalized = email && isValidEmail(email) ? normalizeEmail(email) : null;
    const entry: AdminEntry = { userId: id, pendingEmail: null, email: normalized, addedBy: id, addedAt: new Date().toISOString() };
    await persist([entry], loaded, { id, email: normalized });
    return { success: true, bootstrapped: true };
  } catch (error) {
    if (error instanceof ConfigStoreError) return configFailure(error.code);
    return configFailure("STORE_UNAVAILABLE");
  }
}

function sameEntries(a: readonly AdminEntry[], b: readonly AdminEntry[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
