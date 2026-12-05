import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  DEFAULT_GRANTS,
  FULL_ONLY_FIELDS,
  PERMISSIONS,
  POOL_FIELDS,
  ROLES,
  SUMMARY_FIELDS,
  accessLevel,
  canChangeOverride,
  effectivePermission,
  normaliseLookupPhone,
  reasonOk,
  roleLock,
  shapeLead,
} from "@/lib/crm/access";

const viewer = (id: string, flags: Partial<{ full: boolean; summary: boolean; pool: boolean }> = {}) => ({
  id,
  teamFull: flags.full ?? false,
  teamSummary: flags.summary ?? false,
  pool: flags.pool ?? false,
});

describe("access level", () => {
  test("own lead is full for everyone", () => {
    assert.equal(accessLevel(viewer("a", { pool: true }), "a", "contacting"), "full");
  });
  test("founders (team full) see every lead in full, assigned or not", () => {
    assert.equal(accessLevel(viewer("f", { full: true, summary: true, pool: true }), "b", "won"), "full");
    assert.equal(accessLevel(viewer("f", { full: true, summary: true, pool: true }), null, "new"), "full");
  });
  test("managers see others' leads as summary", () => {
    assert.equal(accessLevel(viewer("m", { summary: true, pool: true }), "b", "contacting"), "summary");
    assert.equal(accessLevel(viewer("m", { summary: true, pool: true }), null, "new"), "summary");
  });
  test("associates see unclaimed open enquiries at pool level only", () => {
    assert.equal(accessLevel(viewer("a", { pool: true }), null, "new"), "pool");
    assert.equal(accessLevel(viewer("a", { pool: true }), null, "contacting"), "pool");
  });
  test("associates never see another owner's lead, or a closed unclaimed one", () => {
    assert.equal(accessLevel(viewer("a", { pool: true }), "b", "new"), "none");
    assert.equal(accessLevel(viewer("a", { pool: true }), null, "lost"), "none");
    assert.equal(accessLevel(viewer("a", { pool: true }), null, "won"), "none");
  });
  test("without pool.view an associate sees only their own leads", () => {
    assert.equal(accessLevel(viewer("a"), null, "new"), "none");
  });
  test("no viewer (signed out, inactive) sees nothing", () => {
    assert.equal(accessLevel(null, null, "new"), "none");
    assert.equal(accessLevel(null, "a", "new"), "none");
  });
});

describe("field allowlists", () => {
  const lead = {
    id: "1", reference: "ABC12345", full_name: "Secret Name", whatsapp_number: "+919000000001",
    incomplete: false, status: "new", assigned_to: null, assignee_name: null, source: "Study Abroad website",
    utm_source: "facebook", utm_medium: "paid", utm_campaign: "c1", utm_content: "x", utm_term: "y", gclid: "g", fbclid: "f",
    landing_page_url: "https://x", cta_source: "hero", created_at: "t", updated_at: "t",
    last_contacted_at: "t", reached_at: "t", closed_at: null, lost_reason: "secret reason", qualified_at: "t",
    first_qualified_at: "t", qualified_by: "x", qualification_note: "secret", next_follow_up_id: "fu", next_follow_up_at: "t", next_follow_up_note: "secret note",
    team_id: "sa", program_kind: "destination", program: "study-in-canada", program_label: "Canada", programmes: [{ slug: "study-in-canada", label: "Canada" }],
    intake: "Jan 2028", intake_month: "2028-01-01", stage_key: "new",
    stage_label: "Not Contacted", likely_duplicate: true, last_submission_at: "t", student_id: "secret-student", contact_id: "secret-contact",
  };
  test("pool exposes only enquiry id, programme, intake, source and receipt time", () => {
    const shaped = shapeLead(lead, "pool");
    assert.deepEqual(Object.keys(shaped).sort(), [...POOL_FIELDS, "access"].sort());
    for (const secret of ["Secret Name", "+919000000001", "secret note", "secret reason", "secret-student", "secret-contact"]) {
      assert.ok(!JSON.stringify(shaped).includes(secret), `pool leaked ${secret}`);
    }
  });
  test("summary is an explicit allowlist without contact details, free text or money", () => {
    const shaped = shapeLead(lead, "summary");
    assert.deepEqual(Object.keys(shaped).sort(), [...POOL_FIELDS, ...SUMMARY_FIELDS, "access"].sort());
    for (const secret of ["+919000000001", "secret note", "secret reason", "https://x"]) {
      assert.ok(!JSON.stringify(shaped).includes(secret), `summary leaked ${secret}`);
    }
    assert.equal(shaped.full_name, "Secret Name");
  });
  test("full keeps every field", () => {
    const shaped = shapeLead(lead, "full");
    assert.equal(shaped.whatsapp_number, "+919000000001");
    assert.equal(shaped.next_follow_up_note, "secret note");
  });
  test("none returns nothing", () => {
    assert.equal(shapeLead(lead, "none"), null);
  });
  test("the three lists do not overlap and phone is full-only", () => {
    const all = [...POOL_FIELDS, ...SUMMARY_FIELDS, ...FULL_ONLY_FIELDS];
    assert.equal(new Set(all).size, all.length);
    assert.ok(FULL_ONLY_FIELDS.includes("whatsapp_number"));
    assert.ok(!SUMMARY_FIELDS.includes("whatsapp_number" as never));
  });
});

describe("permission resolution", () => {
  test("founders hold every permission, locked", () => {
    for (const permission of PERMISSIONS) {
      assert.equal(roleLock("founder", permission.key), true, permission.key);
      assert.equal(effectivePermission({ role: "founder", active: true, roleDefaults: {}, overrides: {} }, permission.key), true);
    }
  });
  test("Counsellors never get team administration, Counsellor management or all teams, even by override", () => {
    for (const key of ["admin.team", "team.manage_counsellors", "teams.all"] as const) {
      assert.equal(roleLock("sales_associate", key), false, key);
      assert.equal(effectivePermission({ role: "sales_associate", active: true, roleDefaults: { [key]: true }, overrides: { [key]: true } }, key), false, key);
    }
  });
  test("a Founder can give one Counsellor an extra permission, which the role default leaves off (D02)", () => {
    const extras = ["team.view_summary", "team.view_full", "team.edit", "team.assign", "team.exceed_capacity", "reports.team", "insights.team", "leads.export"] as const;
    for (const key of extras) {
      assert.equal(roleLock("sales_associate", key), null, key);
      assert.equal(effectivePermission({ role: "sales_associate", active: true, roleDefaults: {}, overrides: {} }, key), false, key);
    }
    const grants = { "team.view_summary": true, "team.view_full": true, "team.edit": true } as const;
    assert.equal(effectivePermission({ role: "sales_associate", active: true, roleDefaults: {}, overrides: grants }, "team.edit"), true);
  });
  test("Managers work on their team's cases and manage Counsellors by default (Q03, Q04)", () => {
    for (const key of ["team.view_full", "team.edit", "team.manage_counsellors"] as const) {
      assert.equal(DEFAULT_GRANTS.sales_manager[key], true, key);
      assert.equal(effectivePermission({ role: "sales_manager", active: true, roleDefaults: DEFAULT_GRANTS.sales_manager, overrides: {} }, key), true, key);
    }
    assert.equal(roleLock("founder", "team.manage_counsellors"), true);
  });
  test("nobody but a founder can manage the team", () => {
    assert.equal(roleLock("sales_manager", "admin.team"), false);
    assert.equal(effectivePermission({ role: "sales_manager", active: true, roleDefaults: { "admin.team": true }, overrides: { "admin.team": true } }, "admin.team"), false);
  });
  test("an override beats the role default for an unlocked permission", () => {
    assert.equal(effectivePermission({ role: "sales_manager", active: true, roleDefaults: { "leads.export": false }, overrides: { "leads.export": true } }, "leads.export"), true);
    assert.equal(effectivePermission({ role: "sales_manager", active: true, roleDefaults: { "team.assign": true }, overrides: { "team.assign": false } }, "team.assign"), false);
  });
  test("a permission needs everything it requires", () => {
    assert.equal(
      effectivePermission({ role: "sales_manager", active: true, roleDefaults: { "team.view_summary": false }, overrides: { "team.edit": true, "team.view_full": true } }, "team.edit"),
      false,
    );
  });
  test("an inactive person has no permissions", () => {
    assert.equal(effectivePermission({ role: "founder", active: false, roleDefaults: {}, overrides: {} }, "admin.team"), false);
  });
  test("unknown permissions are refused", () => {
    assert.equal(effectivePermission({ role: "founder", active: true, roleDefaults: {}, overrides: {} }, "something.else" as never), false);
  });
  test("override changes: never on yourself, never on a locked entry", () => {
    assert.equal(canChangeOverride({ actorId: "f1", targetId: "f1", targetRole: "founder", key: "leads.export" }), "self");
    assert.equal(canChangeOverride({ actorId: "f1", targetId: "a1", targetRole: "sales_associate", key: "admin.team" }), "locked");
    assert.equal(canChangeOverride({ actorId: "f1", targetId: "a1", targetRole: "sales_associate", key: "team.view_full" }), "ok");
    assert.equal(canChangeOverride({ actorId: "f1", targetId: "f2", targetRole: "founder", key: "leads.export" }), "locked");
    assert.equal(canChangeOverride({ actorId: "f1", targetId: "m1", targetRole: "sales_manager", key: "leads.export" }), "ok");
    assert.equal(canChangeOverride({ actorId: "f1", targetId: "a1", targetRole: "sales_associate", key: "leads.claim" }), "ok");
  });
  test("the role list has exactly the three approved roles", () => {
    assert.deepEqual([...ROLES], ["founder", "sales_manager", "sales_associate"]);
  });
});

describe("reasons and phone numbers", () => {
  test("reasons come from the approved list; Other needs an explanation", () => {
    assert.equal(reasonOk("workload", ""), true);
    assert.equal(reasonOk("other", ""), false);
    assert.equal(reasonOk("other", "  ab "), false);
    assert.equal(reasonOk("other", "Client asked for Hindi"), true);
    assert.equal(reasonOk("because", "x"), false);
    assert.equal(reasonOk("", ""), false);
  });
  test("only a complete Indian mobile number is accepted for lookup", () => {
    assert.equal(normaliseLookupPhone("98765 43210"), "+919876543210");
    assert.equal(normaliseLookupPhone("+91 98765-43210"), "+919876543210");
    assert.equal(normaliseLookupPhone("09876543210"), "+919876543210");
    assert.equal(normaliseLookupPhone("919876543210"), "+919876543210");
    assert.equal(normaliseLookupPhone("98765"), null);
    assert.equal(normaliseLookupPhone("9876543"), null);
    assert.equal(normaliseLookupPhone("5876543210"), null);
    assert.equal(normaliseLookupPhone("98765432101"), null);
    assert.equal(normaliseLookupPhone("%987%"), null);
    assert.equal(normaliseLookupPhone("+44 7700 900123"), null, "one Indian mobile rule everywhere (Q20)");
    assert.equal(normaliseLookupPhone("+1 (416) 555-0100"), null);
    assert.equal(normaliseLookupPhone("+91 98765"), null, "an Indian number must be complete");
    assert.equal(normaliseLookupPhone("+0123456789"), null);
    assert.equal(normaliseLookupPhone("447700900123"), null, "a foreign number needs its +");
  });
});
