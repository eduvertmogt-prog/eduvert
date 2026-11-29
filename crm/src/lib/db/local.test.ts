import assert from "node:assert/strict";
import { test } from "node:test";
import { isOpenAuthRoute } from "@/lib/auth/access";
import { isLocalDatabaseUrl, localTestAuthEnabled } from "@/lib/db/local";

const LOCAL = {
  EDUVERT_LOCAL_TEST_AUTH: "true",
  NODE_ENV: "development",
  DATABASE_URL: "postgresql://eduvert:eduvert@127.0.0.1:54330/eduvert_crm_dev",
  BETTER_AUTH_URL: "http://localhost:3100",
};

test("only localhost and 127.0.0.1 Postgres URLs count as local", () => {
  assert.equal(isLocalDatabaseUrl(LOCAL.DATABASE_URL), true);
  assert.equal(isLocalDatabaseUrl("postgresql://u:p@localhost:5432/db"), true);
  assert.equal(isLocalDatabaseUrl("postgresql://u:p@ep-example-pooler.ap-southeast-1.aws.neon.tech/db"), false);
  assert.equal(isLocalDatabaseUrl("postgresql://u:p@127.0.0.1.evil.example/db"), false);
  assert.equal(isLocalDatabaseUrl("https://127.0.0.1/db"), false);
  assert.equal(isLocalDatabaseUrl(""), false);
});

test("test identities need every condition at once", () => {
  assert.equal(localTestAuthEnabled(LOCAL), true);
  assert.equal(localTestAuthEnabled({ ...LOCAL, EDUVERT_LOCAL_TEST_AUTH: undefined }), false);
  assert.equal(localTestAuthEnabled({ ...LOCAL, EDUVERT_LOCAL_TEST_AUTH: "1" }), false);
  assert.equal(localTestAuthEnabled({ ...LOCAL, NODE_ENV: "production" }), false);
  assert.equal(localTestAuthEnabled({ ...LOCAL, DATABASE_URL: "postgresql://u:p@ep-x.neon.tech/db" }), false);
  assert.equal(localTestAuthEnabled({ ...LOCAL, BETTER_AUTH_URL: "https://crm.eduvert.co" }), false);
});

test("the test sign-in route is open only when explicitly enabled", () => {
  assert.equal(isOpenAuthRoute("POST", ["local-test", "sign-in"]), false);
  assert.equal(isOpenAuthRoute("POST", ["local-test", "sign-in"], true), true);
  assert.equal(isOpenAuthRoute("GET", ["local-test", "sign-in"], true), false);
  assert.equal(isOpenAuthRoute("POST", ["sign-up", "email"], true), false);
});

test("local test sign-in answers only requests addressed to this machine", async () => {
  const { isLoopbackHost } = await import("@/lib/auth/local-test");
  for (const host of ["localhost:3100", "127.0.0.1:3100", "[::1]:3100", "localhost"]) assert.equal(isLoopbackHost(host), true, host);
  for (const host of ["192.168.1.20:3100", "crm.eduvert.in", "localhost.evil.test", "", "127.0.0.1.nip.io"]) assert.equal(isLoopbackHost(host), false, host);
});
