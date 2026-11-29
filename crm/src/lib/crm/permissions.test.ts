import assert from "node:assert/strict";
import test from "node:test";
import { canClaim, canExportLeads, canManageTeam, canReassign, canRecordCrmOutcome, dedupeAttention } from "./permissions.ts";
import { PERMISSIONS } from "./access.ts";
import { istDayRange, istLocalToUtc } from "./time.ts";

test("team management, export and reassignment follow the effective permissions", () => {
  const founder = { permissions: PERMISSIONS.map((p) => p.key) };
  const manager = { permissions: ["pool.view", "leads.claim", "team.view_summary", "team.assign", "reports.team"] as const };
  const associate = { permissions: ["pool.view", "leads.claim"] as const };
  assert.equal(canManageTeam(founder), true);
  assert.equal(canManageTeam(manager), false);
  assert.equal(canExportLeads(founder), true);
  assert.equal(canExportLeads(manager), false);
  assert.equal(canReassign(manager), true);
  assert.equal(canReassign(associate), false);
  assert.equal(canRecordCrmOutcome(associate), true);
  assert.equal(canClaim(null), true);
  assert.equal(canClaim("user-1"), false);
});

test("attention queue keeps the first occurrence of a lead", () => {
  const items = dedupeAttention([
    { leadId: "a", label: "overdue" },
    { leadId: "b", label: "new" },
    { leadId: "a", label: "today" },
  ]);
  assert.deepEqual(items.map((item) => item.label), ["overdue", "new"]);
});

test("a Kolkata clock time converts to UTC", () => {
  assert.equal(istLocalToUtc("2026-10-21T15:30"), "2026-10-21T10:00:00.000Z");
  assert.equal(istLocalToUtc("2026-10-21T15:30:00"), "2026-10-21T10:00:00.000Z");
  assert.equal(istLocalToUtc("not-a-time"), null);
});

test("IST day starts at 18:30 UTC the previous evening", () => {
  const during = new Date("2026-10-21T08:00:00.000Z");
  const range = istDayRange(during);
  assert.equal(range.start.toISOString(), "2026-10-20T18:30:00.000Z");
  assert.equal(range.end.toISOString(), "2026-10-21T18:30:00.000Z");
  assert.ok(during >= range.start && during < range.end);
});
