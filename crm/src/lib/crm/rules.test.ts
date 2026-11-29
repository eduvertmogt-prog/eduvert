import assert from "node:assert/strict";
import test from "node:test";
import { UNDO_WINDOW_MS, canEditLead, followUpRequired, isFounder, nextWorkingDayDefault } from "./rules.ts";

test("Founders are the founder role; there is no co-founder role", () => {
  assert.equal(isFounder({ role: "founder" }), true);
  assert.equal(isFounder({ role: "sales_manager" }), false);
  assert.equal(isFounder({ role: "sales_associate" }), false);
  assert.equal(isFounder({ role: "admin" }), false);
});

test("owners edit their own leads; others need team.edit", () => {
  const founder = { id: "f1", permissions: ["team.edit", "team.view_full", "team.view_summary"] as const };
  const manager = { id: "m1", permissions: ["team.view_summary", "team.assign"] as const };
  const associate = { id: "s1", permissions: ["pool.view", "leads.claim"] as const };
  assert.equal(canEditLead(founder, null), true);
  assert.equal(canEditLead(founder, "s1"), true);
  assert.equal(canEditLead(manager, "s1"), false);
  assert.equal(canEditLead(manager, "m1"), true);
  assert.equal(canEditLead(associate, "s1"), true);
  assert.equal(canEditLead(associate, "someone-else"), false);
  // Unassigned leads must be claimed before anyone without team.edit can change them.
  assert.equal(canEditLead(associate, null), false);
});

test("next working day default is 11:00 IST, skipping Sunday", () => {
  // Wednesday 2026-11-11 10:00 IST -> Thursday
  assert.equal(nextWorkingDayDefault(new Date("2026-11-11T04:30:00.000Z")), "2026-11-12T11:00");
  // Friday 2026-11-13 15:00 IST -> Saturday is a working day
  assert.equal(nextWorkingDayDefault(new Date("2026-11-13T09:30:00.000Z")), "2026-11-14T11:00");
  // Saturday 2026-11-14 10:00 IST -> Sunday is skipped, Monday
  assert.equal(nextWorkingDayDefault(new Date("2026-11-14T04:30:00.000Z")), "2026-11-16T11:00");
  // Sunday 2026-11-15 12:00 IST -> Monday
  assert.equal(nextWorkingDayDefault(new Date("2026-11-15T06:30:00.000Z")), "2026-11-16T11:00");
});

test("Saturday 23:30 IST rolls to Monday", () => {
  // 2026-11-14 23:30 IST = 2026-11-14 18:00 UTC
  assert.equal(nextWorkingDayDefault(new Date("2026-11-14T18:00:00.000Z")), "2026-11-16T11:00");
});

test("a time just after 18:30 UTC is already the next day in IST", () => {
  // Thursday 2026-11-12 18:31 UTC = Friday 2026-11-13 00:01 IST -> next day is Saturday
  assert.equal(nextWorkingDayDefault(new Date("2026-11-12T18:31:00.000Z")), "2026-11-14T11:00");
  // 18:29 UTC is still Thursday in IST -> Friday
  assert.equal(nextWorkingDayDefault(new Date("2026-11-12T18:29:00.000Z")), "2026-11-13T11:00");
  // Friday 2026-11-13 18:31 UTC = Saturday 00:01 IST -> Sunday skipped, Monday
  assert.equal(nextWorkingDayDefault(new Date("2026-11-13T18:31:00.000Z")), "2026-11-16T11:00");
});

test("only No answer requires a follow-up", () => {
  assert.equal(followUpRequired("no_answer"), true);
  assert.equal(followUpRequired("spoke_to_prospect"), false);
  assert.equal(followUpRequired("call_back_requested"), false);
  assert.equal(followUpRequired("contact_other"), false);
});

test("undo window is eight seconds", () => {
  assert.equal(UNDO_WINDOW_MS, 8000);
});
