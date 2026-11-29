import assert from "node:assert/strict";
import test from "node:test";
import { contactState, dueByToday, dueLabel, dueSentence, dueShort, followUpPresets, istDayOffset, istLocalInput, relativeAge } from "./present.ts";
import { formatIst, istClock, istDay, istLocalToUtc } from "./time.ts";

// 11 Nov 2026, 10:00 IST
const now = new Date("2026-11-11T04:30:00.000Z");

test("relative age is compact and never negative", () => {
  assert.equal(relativeAge("2026-11-11T04:29:40.000Z", now), "now");
  assert.equal(relativeAge("2026-11-11T04:00:00.000Z", now), "30m");
  assert.equal(relativeAge("2026-11-11T01:30:00.000Z", now), "3h");
  assert.equal(relativeAge("2026-11-09T04:30:00.000Z", now), "2d");
  assert.equal(relativeAge("2026-10-01T04:30:00.000Z", now), "5w");
  assert.equal(relativeAge("2026-11-12T04:30:00.000Z", now), "now");
  assert.equal(relativeAge(null, now), "");
});

test("IST day offset uses the IST calendar, not UTC", () => {
  // 11 Nov 23:30 IST is 11 Nov 18:00 UTC: same IST day
  assert.equal(istDayOffset("2026-11-11T18:00:00.000Z", now), 0);
  // 12 Nov 00:30 IST is 11 Nov 19:00 UTC: next IST day
  assert.equal(istDayOffset("2026-11-11T19:00:00.000Z", now), 1);
  assert.equal(istDayOffset("2026-11-10T10:00:00.000Z", now), -1);
});

test("due labels flag overdue, today and tomorrow", () => {
  assert.equal(dueLabel("2026-11-11T03:30:00.000Z", now).tone, "danger");
  assert.match(dueLabel("2026-11-11T03:30:00.000Z", now).text, /^Overdue · /);
  assert.match(dueLabel("2026-11-09T03:30:00.000Z", now).text, /^Overdue 2d/);
  assert.equal(dueLabel("2026-11-11T09:30:00.000Z", now).tone, "warn");
  assert.match(dueLabel("2026-11-11T09:30:00.000Z", now).text, /^Today /);
  assert.match(dueLabel("2026-11-12T05:30:00.000Z", now).text, /^Tomorrow /);
});

test("contact state prefers a real conversation over an attempt", () => {
  const base = { form_status: "complete" as const, last_contacted_at: null, reached_at: null, status: "new" };
  assert.deepEqual(contactState(base, now), { text: "Not contacted", tone: "warn" });
  assert.equal(contactState({ ...base, form_status: "incomplete" }, now).text, "Form incomplete");
  assert.equal(contactState({ ...base, last_contacted_at: "2026-11-11T02:30:00.000Z" }, now).text, "Tried 2h ago");
  assert.equal(contactState({ ...base, last_contacted_at: "2026-11-11T02:30:00.000Z", reached_at: "2026-11-10T04:30:00.000Z" }, now).tone, "ok");
  assert.equal(contactState({ ...base, status: "lost" }, now).text, "Closed");
});

test("IST datetime inputs round-trip through the server parser", () => {
  const value = istLocalInput(now);
  assert.equal(value, "2026-11-11T10:00");
  assert.equal(istLocalToUtc(value), now.toISOString());
});

test("follow-up presets are in the future and parse on the server", () => {
  const presets = followUpPresets(now);
  assert.ok(presets.length >= 3);
  for (const preset of presets) {
    const utc = istLocalToUtc(preset.value);
    assert.ok(utc, preset.value);
    assert.ok(new Date(utc).getTime() > now.getTime(), preset.label);
  }
  assert.equal(presets.find((preset) => preset.id === "tomorrow")?.value, "2026-11-12T11:00");
  // Before 9 am IST the same-day option is 11 am, not the middle of the night
  const early = followUpPresets(new Date("2026-11-10T20:30:00.000Z"));
  assert.equal(early.find((preset) => preset.id === "later")?.value, "2026-11-11T11:00");
  // 10 am IST: two hours out, on the hour
  assert.equal(presets.find((preset) => preset.id === "later")?.value, "2026-11-11T12:00");
  // After 5 pm IST there is no "later today" option
  const evening = followUpPresets(new Date("2026-11-11T12:30:00.000Z"));
  assert.equal(evening.some((preset) => preset.id === "later"), false);
});

test("short due labels stay compact and never carry a date in brackets", () => {
  assert.deepEqual(dueShort("2026-11-11T03:30:00.000Z", now), { text: "Overdue 9 am", tone: "danger" });
  assert.deepEqual(dueShort("2026-11-10T03:30:00.000Z", now), { text: "Overdue 1d", tone: "danger" });
  assert.deepEqual(dueShort("2026-11-11T11:30:00.000Z", now), { text: "Today 5 pm", tone: "warn" });
  assert.deepEqual(dueShort("2026-11-12T05:30:00.000Z", now), { text: "Tomorrow 11 am", tone: "neutral" });
  assert.deepEqual(dueShort("2026-11-18T05:30:00.000Z", now), { text: "Wed 18 Nov 11 am", tone: "neutral" });
});

test("one time format everywhere: 12-hour clock, minutes only when not zero, year only when not current", () => {
  assert.equal(istClock("2026-11-11T11:30:00.000Z"), "5 pm");
  assert.equal(istClock("2026-11-11T11:37:00.000Z"), "5:07 pm");
  assert.equal(istClock("2026-11-11T18:30:00.000Z"), "12 am");
  assert.equal(istClock("2026-11-11T06:30:00.000Z"), "12 pm");
  assert.equal(istDay("2026-11-14T05:30:00.000Z", now), "Sat 14 Nov");
  assert.equal(istDay("2025-11-14T05:30:00.000Z", now), "Fri 14 Nov 2025");
  assert.equal(formatIst("2026-11-12T05:30:00.000Z", true, now), "Thu 12 Nov, 11 am");
  assert.equal(formatIst("2026-11-12T05:30:00.000Z", false, now), "Thu 12 Nov");
});

test("the Move sheet says when the follow-up was or is due, in words", () => {
  assert.equal(dueSentence("2026-11-10T05:30:00.000Z", now), "Was due Tue 10 Nov, 11 am (23 hours ago)");
  assert.equal(dueSentence("2026-11-12T05:30:00.000Z", now), "Due Thu 12 Nov, 11 am");
});

test("a follow-up due today or overdue is offered as done by default; a future one is not", () => {
  assert.equal(dueByToday("2026-11-10T05:30:00.000Z", now), true);
  assert.equal(dueByToday("2026-11-11T11:30:00.000Z", now), true);
  assert.equal(dueByToday("2026-11-12T05:30:00.000Z", now), false);
});
