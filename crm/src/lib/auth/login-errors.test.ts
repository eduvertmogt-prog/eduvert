import assert from "node:assert/strict";
import test from "node:test";
import { loginErrorNotice } from "./login-errors.ts";

test("no error code, no notice", () => {
  assert.equal(loginErrorNotice(undefined), null);
  assert.equal(loginErrorNotice(""), null);
});

test("account_not_linked says what happened and what to do, without naming an account", () => {
  const n = loginErrorNotice("account_not_linked");
  assert.ok(n);
  assert.match(n.notice, /isn’t connected to a CRM sign-in/);
  assert.match(n.remedy, /Google account you usually use/);
  assert.doesNotMatch(n.notice + n.remedy, /didn’t start|@|connection/);
});

test("unknown codes get the generic message and are never echoed", () => {
  const n = loginErrorNotice("<script>alert(1)</script>");
  assert.ok(n);
  assert.equal(n.notice, "Google sign-in didn’t finish.");
  assert.doesNotMatch(n.notice + n.remedy, /script/);
  assert.equal(loginErrorNotice("toString")?.notice, "Google sign-in didn’t finish.");
});

test("a cancelled Google sign-in is not reported as a failure to start", () => {
  assert.equal(loginErrorNotice("access_denied")?.notice, "Google sign-in was cancelled.");
});

test("a Google account without an invitation is told how access works", () => {
  const n = loginErrorNotice("not_invited");
  assert.ok(n);
  assert.match(n.notice, /doesn’t have access/);
  assert.match(n.remedy, /invitation/);
});

test("a sign-in finished in another tab says to finish in one tab", () => {
  for (const code of ["state_mismatch", "state_not_found", "please_restart_the_process"]) {
    assert.match(loginErrorNotice(code)?.remedy ?? "", /same browser tab/, code);
  }
});
