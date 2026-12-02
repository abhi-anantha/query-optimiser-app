import test from "node:test";
import assert from "node:assert/strict";
import {
  countRemovableAdmins,
  isAdminIn,
  isFirstAdminTestOpen,
  planAdd,
  planRemove,
  type AdminContext,
  type AdminEntry,
} from "../api/adminAccess";
import { slotBillable, type SlotVolumes } from "../api/lib/ingestBillable";

// The user ID that earlier versions treated as a built-in admin. It must now be an ordinary ID.
const FORMER_PUBLISHER_USER_ID = "3f2a9c4e-7b1d-4e8a-9c6f-0d5b2e1a7c90";
const listed = (userId: string): AdminEntry => ({ userId, pendingEmail: null, email: null, addedBy: null, addedAt: null });
const user = (id: string) => ({ id, email: null });
const NOW = "2026-12-02T00:00:00.000Z";

// Issue #31: the app has no built-in admin. Admins come only from the stored list.
test("no user ID is an admin while the stored list is empty", () => {
  for (const id of [FORMER_PUBLISHER_USER_ID, "another-user", "", null, undefined]) {
    assert.equal(isAdminIn([], id), false);
  }
  assert.equal(countRemovableAdmins([]), 0);
  assert.deepEqual(planAdd([], { userId: "someone" }, user(FORMER_PUBLISHER_USER_ID), NOW, false), { ok: false, code: "NOT_ADMIN" });
});

test("listed user IDs are admins and every listed admin counts", () => {
  const entries = [listed("listed-user"), listed(FORMER_PUBLISHER_USER_ID)];
  assert.equal(isAdminIn(entries, "listed-user"), true);
  assert.equal(isAdminIn(entries, FORMER_PUBLISHER_USER_ID), true);
  assert.equal(isAdminIn(entries, "another-user"), false);
  assert.equal(isAdminIn([listed("listed-user")], FORMER_PUBLISHER_USER_ID), false);
  assert.equal(countRemovableAdmins(entries), 2);
  const pending: AdminEntry = { userId: null, pendingEmail: "p@example.com", email: "p@example.com", addedBy: null, addedAt: null };
  assert.equal(countRemovableAdmins([...entries, pending]), 2);
});

test("the last listed admin can't be removed; any other listed admin can", () => {
  const entries = [listed("listed-user"), listed(FORMER_PUBLISHER_USER_ID)];
  const removed = planRemove(entries, { userId: FORMER_PUBLISHER_USER_ID }, user("listed-user"));
  assert.deepEqual(removed, { ok: true, entries: [listed("listed-user")] });
  assert.deepEqual(planRemove([listed("listed-user")], { userId: "listed-user" }, user("listed-user")), { ok: false, code: "LAST_ADMIN" });
  assert.deepEqual(
    planRemove([listed(FORMER_PUBLISHER_USER_ID)], { userId: FORMER_PUBLISHER_USER_ID }, user(FORMER_PUBLISHER_USER_ID)),
    { ok: false, code: "LAST_ADMIN" }
  );
});

test("the first-admin Test connection path is open for a signed-in caller while the list is empty", () => {
  const context = (callerId: string | null, entries: AdminEntry[]): AdminContext => ({
    caller: callerId ? user(callerId) : null,
    loaded: entries.length
      ? { status: "stored", stored: null as never, value: { admins: entries } }
      : { status: "empty", stored: null, value: null },
    entries,
    isAdmin: !!callerId && isAdminIn(entries, callerId),
  });
  assert.equal(isFirstAdminTestOpen(context(FORMER_PUBLISHER_USER_ID, [])), true);
  assert.equal(isFirstAdminTestOpen(context("another-user", [])), true);
  assert.equal(isFirstAdminTestOpen(context(null, [])), false);
  assert.equal(isFirstAdminTestOpen(context("another-user", [listed("listed-user")])), false);
});

test("ingest preserves public and included units within one 15-minute slot", () => {
  const slot: SlotVolumes = {
    fullStackGiBHours: 0.25, otlpGiB: 1, fixedRateGiB: 0, adaptiveGiB: 1, otherTraceGiB: 2,
    fullStackDataPoints: 1000, otherDataPoints: 50,
  };
  const standard = slotBillable(slot, { extendedTraceIngest: false });
  const extended = slotBillable(slot, { extendedTraceIngest: true });
  assert.equal(standard.metricsBillableDataPoints, 150);
  assert.equal(standard.tracesBillableGiB, 3);
  assert.equal(extended.tracesBillableGiB, 4 - 3000 / 1048576);
  assert.equal(extended.tracesIncludedGiB + extended.tracesBillableGiB, 4);
});
