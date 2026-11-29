import assert from "node:assert/strict";
import test from "node:test";
import { isOpenAuthRoute } from "./access.ts";

test("only the five routes the CRM uses are open", () => {
  assert.equal(isOpenAuthRoute("POST", ["sign-in", "social"]), true);
  assert.equal(isOpenAuthRoute("GET", ["callback", "google"]), true);
  assert.equal(isOpenAuthRoute("GET", ["get-session"]), true);
  assert.equal(isOpenAuthRoute("POST", ["sign-out"]), true);
  assert.equal(isOpenAuthRoute("GET", ["error"]), true);
});

test("the method must match", () => {
  assert.equal(isOpenAuthRoute("GET", ["sign-in", "social"]), false);
  assert.equal(isOpenAuthRoute("POST", ["get-session"]), false);
  assert.equal(isOpenAuthRoute("GET", ["sign-out"]), false);
  assert.equal(isOpenAuthRoute("post", ["sign-in", "social"]), true);
});

test("everything else Better Auth could serve is closed", () => {
  for (const path of [
    "sign-up/email", "sign-in/email", "sign-in/social/extra", "callback/github", "callback", "link-social", "unlink-account",
    "list-accounts", "update-user", "delete-user", "change-email", "change-password", "set-password", "list-sessions",
    "revoke-session", "revoke-sessions", "revoke-other-sessions", "get-access-token", "refresh-token", "account-info",
    "update-session", "request-password-reset", "reset-password", "verify-email", "send-verification-email", "ok",
    "admin/list-users", "admin/impersonate-user", "",
  ]) {
    for (const method of ["GET", "POST"]) assert.equal(isOpenAuthRoute(method, path.split("/")), false, `${method} ${path}`);
  }
});

test("Google client settings must have the right shape", async () => {
  const { googleClientProblem } = await import("./access.ts");
  const id = "123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com";
  // A fake value in the real format, assembled here so secret scanners do not mistake it for a leaked credential.
  const secret = ["GOCSPX", "abcdefghijklmnopqrstuvwxyz12"].join("-");
  assert.equal(googleClientProblem(id, secret), null);
  assert.match(googleClientProblem(`Client secret: ${secret} Client ID: ${id}`, secret) ?? "", /CLIENT_ID/);
  assert.match(googleClientProblem(` ${id}`, secret) ?? "", /CLIENT_ID/);
  assert.match(googleClientProblem(id, `Client secret: ${secret}`) ?? "", /CLIENT_SECRET/);
  assert.match(googleClientProblem(id, id) ?? "", /CLIENT_SECRET/);
  assert.match(googleClientProblem(id, "") ?? "", /CLIENT_SECRET/);
});
