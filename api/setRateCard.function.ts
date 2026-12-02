import { overrideWarnings, resetRateCard, upsertRateCard, type RateCard, type RateCardInput } from "./rateCard";
import { requireAdmin } from "./adminAccess";
import { configFailure, errorCodeOf } from "./lib/configStore";

interface SetRateCardPayload {
  /** A positive number sets the manual (override) rate; null clears it ("not entered"); omitted keeps it. */
  queryRatePerGib?: number | null;
  ingestRatePerGib?: number | null;
  retainStandardRatePerGibDay?: number | null;
  retainRwiqRatePerGibDay?: number | null;
  /** R2: turns the manual override on/off (U7). Omitted keeps the stored setting. */
  overrideEnabled?: boolean;
  reset?: boolean;
}

// R2: value-neutral (U12). The old $10 ceiling (MAX_REASONABLE_RATE) is gone; a rate must be
// a positive finite number. Entries more than 100× above or below the public list price are
// saved and returned with non-blocking `warnings` (api/rateCard.ts overrideWarnings).
function isValidRate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export default async function (payload: SetRateCardPayload = {}) {
  // Real enforcement point (not the UI, which only hides/disables controls): the rate
  // card feeds every cost figure across this app, so only app admins may change it.
  // R1: the check is by user ID (api/adminAccess.ts requireAdmin), fail closed.
  const gate = await requireAdmin();
  if (gate.ok === false) return gate.failure;

  if (payload?.reset) {
    try {
      return { success: true, rateCard: await resetRateCard(gate.caller.id), warnings: [] };
    } catch (error) {
      return configFailure(errorCodeOf(error));
    }
  }

  const input: RateCardInput = {};
  const candidates: [keyof RateCard, unknown][] = [
    ["queryRatePerGib", payload?.queryRatePerGib],
    ["ingestRatePerGib", payload?.ingestRatePerGib],
    ["retainStandardRatePerGibDay", payload?.retainStandardRatePerGibDay],
    ["retainRwiqRatePerGibDay", payload?.retainRwiqRatePerGibDay],
  ];

  for (const [key, value] of candidates) {
    if (value === undefined) continue;
    if (value === null) {
      input[key] = null;
      continue;
    }
    if (!isValidRate(value)) {
      return configFailure("INVALID_INPUT", `${key}: rate must be a positive number.`);
    }
    input[key] = value;
  }

  const overrideEnabled = payload?.overrideEnabled;
  if (overrideEnabled !== undefined && typeof overrideEnabled !== "boolean") {
    return configFailure("INVALID_INPUT", "overrideEnabled must be true or false.");
  }

  try {
    const rateCard = await upsertRateCard(input, gate.caller.id, { overrideEnabled });
    return { success: true, rateCard, warnings: overrideWarnings(input) };
  } catch (error) {
    // Enumerated code only (CONFLICT / IAM_WRITE_MISSING / STORE_UNAVAILABLE) — no leaked
    // stack traces/internal detail to the frontend (Phase 8 security hardening).
    return configFailure(errorCodeOf(error));
  }
}
