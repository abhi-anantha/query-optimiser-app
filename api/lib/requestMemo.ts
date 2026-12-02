import { getCurrentUserDetails } from "@dynatrace-sdk/app-environment";

// Q20-P — a short-lived, per-user memo used to make one Asset Workspace request fetch each
// shared input (a dashboard document, the rate card) once instead of once per caller.
//
// Why a short TTL rather than a true per-request scope: the 5 finding-type functions call
// api/lib/realQueryText.ts and api/rateCard.ts themselves, and they must stay unchanged, so
// there is no request object to hang a cache on. The JavaScript runtime gives no
// async-context API either. A memo that lives a few seconds and is keyed by the calling
// user covers one request's burst of calls (they all start within the first seconds)
// without serving one user's view of a document to another user.
//
// Fail closed: when the calling user cannot be identified, nothing is memoised — every
// call runs its loader, exactly as before this change.

const MISSING_USER_PLACEHOLDERS = new Set(["", "dt.missing.user.id", "dt.missing.user.email"]);

function currentUserScope(): string | null {
  try {
    const { id, email } = getCurrentUserDetails();
    if (id && !MISSING_USER_PLACEHOLDERS.has(id)) return `id:${id}`;
    if (email && !MISSING_USER_PLACEHOLDERS.has(email)) return `email:${email}`;
  } catch {
    // Fall through: unknown user, no memo.
  }
  return null;
}

interface Entry<T> {
  expiresAt: number;
  value: Promise<T>;
}

export interface ScopedMemo<T> {
  /** Returns the memoised value for `key` (scoped to the calling user), or runs `load`.
   * A loaded value is kept only when `keep(value)` is true (default: always); a rejected
   * load is never kept. */
  get(key: string, load: () => Promise<T>, keep?: (value: T) => boolean): Promise<T>;
  /** Drops every entry (e.g. after the underlying data was written). */
  clear(): void;
}

export function createScopedMemo<T>(ttlMs: number, maxEntries = 500): ScopedMemo<T> {
  const entries = new Map<string, Entry<T>>();

  function prune(now: number): void {
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= now) entries.delete(key);
    }
    // Map iteration is insertion order, so this drops the oldest entries first.
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  }

  return {
    get(key, load, keep = () => true) {
      const scope = currentUserScope();
      if (scope === null) return load();
      const now = Date.now();
      const fullKey = `${scope}::${key}`;
      const existing = entries.get(fullKey);
      if (existing && existing.expiresAt > now) return existing.value;

      const value = load();
      const entry: Entry<T> = { expiresAt: now + ttlMs, value };
      entries.set(fullKey, entry);
      prune(now);
      value.then(
        (resolved) => {
          if (!keep(resolved) && entries.get(fullKey) === entry) entries.delete(fullKey);
        },
        () => {
          if (entries.get(fullKey) === entry) entries.delete(fullKey);
        }
      );
      return value;
    },
    clear() {
      entries.clear();
    },
  };
}
