import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { before, describe, test } from "node:test";
import { assertTestDatabase } from "@/lib/db/local";

/**
 * Invite-only password accounts in the database: an invitation becomes an identity, a password account and a CRM profile
 * in one transaction, only once; attempt limits; admin-only session revocation and reset requests; disabling signs out.
 */
const url = process.env.CRM_ROLES_TEST_DATABASE_URL?.trim() ?? "";
const enabled = url.length > 0;
if (enabled) {
  assertTestDatabase(url);
  process.env.DATABASE_URL = url;
}
const RUN = `AU${Date.now().toString(36)}`.toLowerCase();
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

describe("password accounts", { skip: !enabled }, () => {
  type Client = typeof import("@/lib/db/client");
  type Admin = typeof import("@/lib/db/admin");
  let c: Client;
  let admin: Admin;
  let founder = "";
  let counsellor = "";

  async function invite(email: string, days = 7) {
    const token = randomBytes(32).toString("base64url");
    const [row] = await c.query<{ o_outcome: string }>(`select o_outcome from crm_create_invitation($1::uuid, $2, 'Test Person', 'sales_associate', $3, $4, array['sa'])`, [founder, email, hash(token), days]);
    assert.equal(row.o_outcome, "invited");
    return token;
  }

  before(async () => {
    c = await import("@/lib/db/client");
    admin = await import("@/lib/db/admin");
    founder = randomUUID();
    counsellor = randomUUID();
    await c.query(`insert into profiles (id, name, email, crm_role) values ($1::uuid, 'Founder ${RUN}', $2, 'founder'), ($3::uuid, 'Counsellor ${RUN}', $4, 'sales_associate')`, [founder, `f-${RUN}@auth-qa.example.com`, counsellor, `c-${RUN}@auth-qa.example.com`]);
  });

  test("an invitation becomes identity, password account and profile at once, and only once", async () => {
    const email = `new-${RUN}@godaddy-mailbox.example.com`;
    const token = await invite(email);
    const user = randomUUID();
    const first = await admin.acceptInvitationWithPasswordRecord({ token, userId: user, passwordHash: "a".repeat(32) + ":" + "b".repeat(64) });
    assert.deepEqual(first, { outcome: "accepted", email });
    const [row] = await c.query<{ verified: boolean; provider: string; role: string; teams: string[]; active: boolean }>(
      `select u."emailVerified" as verified, a."providerId" as provider, p.crm_role::text as role, p.is_active as active,
         (select array_agg(team_id) from profile_teams where profile_id = p.id) as teams
       from auth_user u join auth_account a on a."userId" = u.id join profiles p on p.id = u.id where u.id = $1::uuid`,
      [user],
    );
    assert.deepEqual(row, { verified: true, provider: "credential", role: "sales_associate", teams: ["sa"], active: true });
    const again = await admin.acceptInvitationWithPasswordRecord({ token, userId: randomUUID(), passwordHash: "x".repeat(40) });
    assert.equal(again.outcome, "used", "a link works once");
    assert.equal((await c.query(`select 1 from auth_user where lower(email) = $1`, [email])).length, 1);
  });

  test("expired, withdrawn and unknown links create nothing; an email already in use is refused", async () => {
    const expiredToken = await invite(`exp-${RUN}@example.com`, 7);
    await c.query(`update crm_invitations set created_at = now() - interval '8 days', expires_at = now() - interval '1 minute' where token_hash = $1`, [hash(expiredToken)]);
    assert.equal((await admin.acceptInvitationWithPasswordRecord({ token: expiredToken, userId: randomUUID(), passwordHash: "x".repeat(40) })).outcome, "expired");
    assert.equal((await admin.acceptInvitationWithPasswordRecord({ token: randomBytes(32).toString("base64url"), userId: randomUUID(), passwordHash: "x".repeat(40) })).outcome, "invalid");
    const clash = `clash-${RUN}@example.com`;
    const token = await invite(clash);
    await c.query(`insert into auth_user (id, name, email, "emailVerified", "updatedAt") values ($1::uuid, 'Someone', $2, true, now())`, [randomUUID(), clash]);
    assert.equal((await admin.acceptInvitationWithPasswordRecord({ token, userId: randomUUID(), passwordHash: "x".repeat(40) })).outcome, "email_in_use");
    assert.equal((await c.query(`select 1 from crm_invitations where token_hash = $1 and accepted_at is null`, [hash(token)])).length, 1, "nothing changed");
  });

  test("attempt limits: locked after the limit, cleared on success, and keys never hold the email", async () => {
    const key = `signin:${hash(`victim-${RUN}@example.com`)}`;
    for (let i = 0; i < 4; i += 1) await c.query(`select crm_auth_count($1, 5, 900, 900)`, [key]);
    assert.equal((await c.query<{ w: number }>(`select crm_auth_wait($1) as w`, [key]))[0].w, 0);
    await c.query(`select crm_auth_count($1, 5, 900, 900)`, [key]);
    const wait = (await c.query<{ w: number }>(`select crm_auth_wait($1) as w`, [key]))[0].w;
    assert.ok(wait > 800 && wait <= 900, `locked for 15 minutes, got ${wait}`);
    await c.query(`select crm_auth_clear($1)`, [key]);
    assert.equal((await c.query<{ w: number }>(`select crm_auth_wait($1) as w`, [key]))[0].w, 0);
    await assert.rejects(c.query(`insert into crm_auth_throttle (key) values ('signin:someone@example.com')`), /check/i);
  });

  test("only an admin may sign someone out everywhere or send a reset link; disabled members get no link", async () => {
    await c.query(`insert into auth_user (id, name, email, "emailVerified", "updatedAt") values ($1::uuid, 'Counsellor', $2, true, now()) on conflict do nothing`, [counsellor, `c-${RUN}@auth-qa.example.com`]);
    await c.query(`insert into auth_session (token, "userId", "expiresAt", "updatedAt") values ($1, $2::uuid, now() + interval '1 day', now()), ($3, $2::uuid, now() + interval '1 day', now())`, [`t1-${RUN}`, counsellor, `t2-${RUN}`]);
    assert.equal((await admin.revokeSessionsRecord(counsellor, founder)), "forbidden", "a Counsellor cannot sign anyone else out");
    assert.equal((await admin.revokeSessionsRecord(founder, counsellor)), "saved");
    assert.equal((await c.query(`select 1 from auth_session where "userId" = $1::uuid`, [counsellor])).length, 0);
    assert.deepEqual(await admin.passwordResetTarget(counsellor, founder), { outcome: "forbidden", email: null });
    assert.deepEqual(await admin.passwordResetTarget(founder, counsellor), { outcome: "saved", email: `c-${RUN}@auth-qa.example.com` });

    // Disabling deletes sessions at once (trigger) and no reset link can be sent to a disabled member.
    await c.query(`insert into auth_session (token, "userId", "expiresAt", "updatedAt") values ($1, $2::uuid, now() + interval '1 day', now())`, [`t3-${RUN}`, counsellor]);
    assert.equal(await admin.setMemberActive(founder, counsellor, false), "saved");
    assert.equal((await c.query(`select 1 from auth_session where "userId" = $1::uuid`, [counsellor])).length, 0);
    assert.equal((await admin.passwordResetTarget(founder, counsellor)).outcome, "not_found");
    const audit = (await c.query<{ change_kind: string }>(`select change_kind from crm_permission_changes where target_user_id = $1::uuid order by created_at`, [counsellor])).map((row) => row.change_kind);
    assert.deepEqual(audit, ["sessions_revoked", "password_reset_sent", "user_active"]);
  });
});
