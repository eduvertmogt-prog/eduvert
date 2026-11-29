import assert from "node:assert/strict";
import { test } from "node:test";
import { runDrains } from "../src/index.mjs";

test("each site is called with its own token; counts are reported, never bodies or secrets", async () => {
  const calls = [];
  const fake = async (url, init) => {
    calls.push({ url, auth: init.headers.authorization });
    return Response.json({ sent: 2, retried: 1, rejected: 0, pending: 1, secretLooking: "x" });
  };
  const results = await runDrains({ SA_DRAIN_URL: "https://sa.test/api/crm-outbox/drain", SA_DRAIN_TOKEN: "a".repeat(40), DM_DRAIN_URL: "https://dm.test/api/crm-outbox/drain", DM_DRAIN_TOKEN: "b".repeat(40) }, fake);
  assert.deepEqual(calls.map((c) => [c.url, c.auth]), [["https://sa.test/api/crm-outbox/drain", `Bearer ${"a".repeat(40)}`], ["https://dm.test/api/crm-outbox/drain", `Bearer ${"b".repeat(40)}`]]);
  assert.deepEqual(results[0], { site: "sa", ok: true, status: 200, sent: 2, retried: 1, rejected: 0, pending: 1 });
  assert.ok(!JSON.stringify(results).includes("a".repeat(40)));
});

test("a site that is down or unconfigured does not stop the other", async () => {
  const fake = async (url) => {
    if (url.includes("sa")) throw Object.assign(new Error("down"), { name: "TypeError" });
    return Response.json({ sent: 1 }, { status: 200 });
  };
  const results = await runDrains({ SA_DRAIN_URL: "https://sa.test/x", SA_DRAIN_TOKEN: "t".repeat(40), DM_DRAIN_URL: "https://dm.test/x", DM_DRAIN_TOKEN: "u".repeat(40) }, fake);
  assert.equal(results[0].ok, false);
  assert.equal(results[1].sent, 1);
  assert.equal((await runDrains({}, fake))[0].error, "not configured");
});
