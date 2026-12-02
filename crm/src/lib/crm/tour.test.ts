import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { PERMISSIONS, roleLock, type PermissionKey, type Role } from "@/lib/crm/access";
import { checklist, tourKind, tourSteps } from "@/lib/crm/tour";

const DEFAULTS: Record<Role, PermissionKey[]> = {
  founder: PERMISSIONS.map((p) => p.key),
  sales_manager: ["pool.view", "leads.claim", "team.view_summary", "reports.team", "team.assign"],
  sales_associate: ["pool.view", "leads.claim"],
};
const ids = (role: Role, permissions = DEFAULTS[role], capacity = 20) => tourSteps({ role, permissions, capacity }).map((s) => s.id);

describe("guided tour steps", () => {
  test("Founder: Today, All/Mine, claim, every lead in full with reassign, follow-up ownership, invite, permissions", () => {
    assert.deepEqual(ids("founder"), ["welcome", "today", "scope", "claim", "leads", "follow-ups", "invite", "permissions", "replay"]);
    const leads = tourSteps({ role: "founder", permissions: DEFAULTS.founder, capacity: 20 }).find((s) => s.id === "leads");
    assert.match(leads?.body ?? "", /Change owner/);
  });
  test("Manager: team leads with allocate or reassign, unclaimed on the Unassigned tab; no invite or permissions", () => {
    assert.deepEqual(ids("sales_manager"), ["welcome", "today", "scope", "claim", "leads", "unclaimed", "follow-ups", "replay"]);
    const steps = tourSteps({ role: "sales_manager", permissions: DEFAULTS.sales_manager, capacity: 20 });
    assert.match(steps.find((s) => s.id === "leads")?.body ?? "", /Assign or Change owner/);
    assert.equal(steps.find((s) => s.id === "unclaimed")?.anchor, "view-unassigned");
  });
  test("Counsellor: claim with a case limit, find, follow-ups, log a call and how to hand a case over", () => {
    assert.deepEqual(ids("sales_associate"), ["welcome", "today", "scope", "claim", "find", "follow-ups", "work", "replay"]);
    const work = tourSteps({ role: "sales_associate", permissions: DEFAULTS.sales_associate, capacity: 20 }).find((s) => s.id === "work");
    assert.match(work?.body ?? "", /ask from the case page with a reason/);
    assert.match(work?.body ?? "", /Contact Attempted/);
  });
  test("no tour is longer than 9 steps, and no two steps in a row point at the same control", () => {
    for (const role of ["founder", "sales_manager", "sales_associate"] as Role[]) {
      const steps = tourSteps({ role, permissions: DEFAULTS[role], capacity: 20 });
      assert.ok(steps.length <= 9, `${role}: ${steps.length}`);
      for (let i = 1; i < steps.length; i++) if (steps[i].anchor) assert.notEqual(steps[i].anchor, steps[i - 1].anchor, `${role} ${steps[i].id}`);
    }
  });
  test("the Claim step reads the CRM-wide case limit for Counsellors, per team (Q01)", () => {
    const step = tourSteps({ role: "sales_associate", permissions: DEFAULTS.sales_associate, capacity: 12 }).find((s) => s.id === "claim");
    assert.match(step?.body ?? "", /up to 12 open cases in each team/);
    assert.match(step?.fallback ?? "", /up to 12 open cases in each team/);
    assert.match(checklist({ role: "sales_associate", permissions: DEFAULTS.sales_associate, capacity: 12 }).map((i) => i.text).join(" "), /up to 12 open cases in each team/);
    const none = tourSteps({ role: "sales_associate", permissions: DEFAULTS.sales_associate, capacity: null }).find((s) => s.id === "claim");
    assert.doesNotMatch(none?.body ?? "", /up to/, "no default limit");
  });
  test("steps follow effective permissions, including overrides", () => {
    assert.ok(!ids("sales_associate", ["pool.view"]).includes("claim"), "associate with claim turned off");
    const noAssign = tourSteps({ role: "sales_manager", permissions: ["pool.view", "leads.claim", "team.view_summary"], capacity: 20 }).find((s) => s.id === "leads");
    assert.doesNotMatch(noAssign?.body ?? "", /Change owner/, "manager without team.assign");
    const unlimited = tourSteps({ role: "sales_associate", permissions: [...DEFAULTS.sales_associate, "team.exceed_capacity"], capacity: 20 }).find((s) => s.id === "claim");
    assert.doesNotMatch(unlimited?.body ?? "", /open cases in each team/);
    assert.equal(tourKind({ role: "sales_manager", permissions: ["pool.view"], capacity: 20 }), "associate");
  });
  test("the Claim step explains what happens when someone else claims first", () => {
    for (const role of ["founder", "sales_manager", "sales_associate"] as Role[]) {
      const claim = tourSteps({ role, permissions: DEFAULTS[role], capacity: 20 }).find((s) => s.id === "claim");
      assert.match(claim?.body ?? "", /claims it a moment before you/);
      assert.ok(claim?.fallback, "has an empty-queue fallback");
    }
  });
  test("every step pointing at Today's queue or Claim has a fallback for an empty queue", () => {
    for (const role of ["founder", "sales_manager", "sales_associate"] as Role[]) {
      for (const s of tourSteps({ role, permissions: DEFAULTS[role], capacity: 20 })) if (s.anchor === "queue" || s.anchor === "claim") assert.ok(s.fallback, `${role} ${s.id}`);
    }
  });
  test("defaults used here match the locks (founder holds everything)", () => {
    for (const p of PERMISSIONS) assert.notEqual(roleLock("founder", p.key), false);
  });
});
