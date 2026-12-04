import assert from "node:assert/strict";
import test from "node:test";
import { cmsSites, safeNext, sameSecret } from "./sso.ts";

/* Sign-in to the website editors through the CRM (lib/cms/sso.ts): the parts that don't need a database. */

const SECRET = "x".repeat(40);

test("websites come from CMS_SITES; bad entries are ignored", () => {
  const before = process.env.CMS_SITES;
  process.env.CMS_SITES = JSON.stringify({
    dm: { origin: "http://localhost:5185/edit", secret: SECRET },
    sa: { origin: "https://studyabroad.example", secret: SECRET },
    weak: { origin: "https://weak.example", secret: "short" },
    plain: { origin: "http://insecure.example", secret: SECRET },
    "Bad Key": { origin: "https://x.example", secret: SECRET },
  });
  try {
    assert.deepEqual(Object.keys(cmsSites()).sort(), ["dm", "sa"]);
    assert.equal(cmsSites().dm.origin, "http://localhost:5185", "only the origin is kept");
    process.env.CMS_SITES = "not json";
    assert.deepEqual(cmsSites(), {});
  } finally {
    if (before === undefined) delete process.env.CMS_SITES;
    else process.env.CMS_SITES = before;
  }
});

test("after signing in, only the editor sign-in step can be the next page", () => {
  assert.equal(safeNext("/admin/cms-sign-in?site=dm&state=abc_DEF-123"), "/admin/cms-sign-in?site=dm&state=abc_DEF-123");
  for (const bad of ["https://evil.example/", "//evil.example", "/admin/cases", "/admin/cms-sign-in?x=<script>", undefined, 3]) assert.equal(safeNext(bad), null, String(bad));
});

test("secrets are compared fully (length and every character)", () => {
  assert.equal(sameSecret(SECRET, SECRET), true);
  assert.equal(sameSecret(SECRET, `${SECRET}x`), false);
  assert.equal(sameSecret(SECRET, `y${SECRET.slice(1)}`), false);
  assert.equal(sameSecret("", SECRET), false);
});

test("a member id that isn't a CRM id is never active (no database needed to refuse it)", async () => {
  const { memberActive } = await import("./sso.ts");
  for (const bad of [undefined, 3, "", "abc", "'; drop table profiles; --", "x".repeat(36)]) assert.equal(await memberActive(bad), false, String(bad));
});
