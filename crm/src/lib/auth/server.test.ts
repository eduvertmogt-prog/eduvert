import assert from "node:assert/strict";
import test from "node:test";
import { isOpenAuthRoute } from "./access.ts";
import { passwordProblem } from "./password.ts";

const OPEN = [["POST", "sign-in/email"], ["GET", "get-session"], ["POST", "sign-out"], ["POST", "request-password-reset"], ["POST", "reset-password"], ["POST", "change-password"], ["GET", "error"]];

test("only the routes invite-only email and password sign-in needs are open", () => {
  for (const [method, path] of OPEN) assert.equal(isOpenAuthRoute(method, path.split("/")), true, `${method} ${path}`);
});

test("the method must match", () => {
  assert.equal(isOpenAuthRoute("GET", ["sign-in", "email"]), false);
  assert.equal(isOpenAuthRoute("POST", ["get-session"]), false);
  assert.equal(isOpenAuthRoute("GET", ["reset-password"]), false);
  assert.equal(isOpenAuthRoute("post", ["sign-in", "email"]), true);
});

test("sign-up, social sign-in and everything else Better Auth could serve is closed", () => {
  for (const path of [
    "sign-up/email", "sign-in/social", "callback/google", "callback/github", "callback", "link-social", "unlink-account",
    "list-accounts", "update-user", "delete-user", "change-email", "set-password", "list-sessions", "revoke-session",
    "revoke-sessions", "revoke-other-sessions", "get-access-token", "refresh-token", "account-info", "update-session",
    "reset-password/abc", "forget-password", "verify-email", "send-verification-email", "ok", "admin/list-users",
    "admin/impersonate-user", "local-test/sign-in", "",
  ]) {
    for (const method of ["GET", "POST"]) assert.equal(isOpenAuthRoute(method, path.split("/")), false, `${method} ${path}`);
  }
});

test("passwords: long enough, not common, not the email", () => {
  assert.match(passwordProblem("short") ?? "", /12 characters/);
  assert.match(passwordProblem("password1234") ?? "", /easy to guess/);
  assert.match(passwordProblem("aaaaaaaaaaaaaa") ?? "", /easy to guess/);
  assert.match(passwordProblem("priya.sharma-2027!", "priya.sharma@example.com") ?? "", /email/);
  assert.equal(passwordProblem("copper kettle morning rain"), null);
  assert.match(passwordProblem("x".repeat(129)) ?? "", /at most/);
});
