import assert from "node:assert/strict";
import test from "node:test";
import { describeActivity } from "./activity-text.ts";

const names = new Map([
  ["u1", "Asha"],
  ["u2", "Ravi"],
]);
const base = { previous_value: null, new_value: null, note: null, actor_user_id: "u1" };
const format = (iso: string) => `<${iso}>`;

test("stage changes read as a sentence with both stages", () => {
  const line = describeActivity({ ...base, activity_type: "status_changed", previous_value: "new", new_value: "contacting" }, names, format);
  assert.equal(line.text, "Asha moved the stage from Not contacted yet to Contacted");
  assert.equal(line.tone, "state");
});

test("assignments name people, not ids", () => {
  assert.equal(describeActivity({ ...base, activity_type: "lead_reassigned", previous_value: "u1", new_value: "u2" }, names, format).text, "Asha reassigned this case from Asha to Ravi");
  assert.equal(describeActivity({ ...base, activity_type: "lead_reassigned", previous_value: "u2", new_value: null }, names, format).text, "Asha unassigned this case (was Ravi)");
});

test("call results and notes carry their note as detail", () => {
  const line = describeActivity({ ...base, activity_type: "no_answer", note: "Rang twice" }, names, format);
  assert.equal(line.text, "Asha called: no answer");
  assert.equal(line.detail, "Rang twice");
});

test("website events have no actor and capitalise", () => {
  assert.equal(describeActivity({ ...base, actor_user_id: null, activity_type: "lead_submitted" }, names, format).text, "Enquiry received");
});

test("follow-up events show readable times and recognise an undone completion", () => {
  assert.equal(describeActivity({ ...base, activity_type: "follow_up_scheduled", new_value: "2026-11-12T05:30:00.000Z" }, names, format).text, "Asha scheduled a follow-up for <2026-11-12T05:30:00.000Z>");
  assert.equal(describeActivity({ ...base, activity_type: "follow_up_scheduled", new_value: "2026-11-12 05:30:00+00", note: "Completion undone" }, names, format).text, "Asha reopened a follow-up due <2026-11-12T05:30:00+00:00>");
});

test("payments show rupees", () => {
  assert.match(describeActivity({ ...base, activity_type: "payment_recorded", new_value: "15000.5" }, names, format).text, /^Asha recorded a payment of ₹15,000\.50$/);
});

test("opening the dialler is quiet", () => {
  assert.equal(describeActivity({ ...base, activity_type: "dialler_opened" }, names, format).tone, "quiet");
});

test("an undone stage change reads as an undo, never as a note", () => {
  for (const note of ["[undo]", "Undo"]) {
    const line = describeActivity({ ...base, activity_type: "status_changed", previous_value: "interested", new_value: "contacting", note }, names, format);
    assert.equal(line.text, "Asha undid the stage change (back to Contacted)");
    assert.equal(line.detail, null);
  }
  assert.equal(describeActivity({ ...base, activity_type: "lead_reopened", new_value: "new", note: "[undo]" }, names, format).text, "Asha undid the stage change (back to Not contacted yet)");
});

test("case events use plain words", () => {
  assert.equal(describeActivity({ ...base, actor_user_id: null, activity_type: "lead_submitted", new_value: "free_demo" }, names, format).text, "Enquiry received: Free demo");
  assert.equal(describeActivity({ ...base, actor_user_id: null, activity_type: "re_enquired", new_value: "counselling" }, names, format).text, "Enquired again: Counselling");
  const stages = new Map([["applying", "Applying"], ["offer_received", "Offer received"]]);
  assert.equal(describeActivity({ ...base, activity_type: "stage_changed", previous_value: "applying", new_value: "offer_received" }, names, format, stages).text, "Asha moved the stage from Applying to Offer received");
});
