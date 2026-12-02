import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { csvCell } from "./csv.ts";
import { closeReasonValue, intakeLabel, intakeMonthValue, statusLabel } from "./labels.ts";
import { PHONE_MESSAGE, normalisePhone, phoneSearchDigits } from "./phone.ts";
import { RESPONSE_HOURS, isPastIst, istNowLocal, responseDeadline } from "./present.ts";
import { CONNECTED_WITHIN_MINUTES, siteHealth } from "./health.ts";

/* Unit tests for the December 2026 decisions (eduvert-crm-decisions.md). The database rules have their own suite. */

describe("one Indian mobile rule (Q20, D41)", () => {
  test("ten digits starting 6-9, with an optional +91, 91 or 0", () => {
    for (const input of ["9876543210", "+91 98765-43210", "919876543210", "09876543210", "(+91) 98765 43210", "6000000000"]) {
      assert.ok(normalisePhone(input)?.startsWith("+91"), input);
    }
    assert.equal(normalisePhone("+91 98765-43210"), "+919876543210");
  });
  test("everything else is refused, numbers abroad included", () => {
    for (const input of ["5876543210", "12345", "+44 20 7946 0958", "+1 416 555 0100", "98765432101", "+92 300 1234567", "abcdefghij", ""]) {
      assert.equal(normalisePhone(input), null, input);
    }
    assert.match(PHONE_MESSAGE, /10-digit Indian mobile number starting with 6, 7, 8 or 9/);
  });
  test("search finds a number however it was typed (D29)", () => {
    assert.equal(phoneSearchDigits("09876543210"), "9876543210");
    assert.equal(phoneSearchDigits("+91 98765 43210"), "9876543210");
    assert.equal(phoneSearchDigits("919876543210"), "9876543210");
    assert.equal(phoneSearchDigits("98765"), "98765");
    assert.equal(phoneSearchDigits("09876"), "9876");
    assert.equal(phoneSearchDigits("Ravi"), null);
  });
});

describe("CSV export cannot run formulas (F13)", () => {
  test("text starting with =, +, -, @, a tab or a carriage return is neutralised", () => {
    assert.equal(csvCell("=HYPERLINK(\"x\")"), `"'=HYPERLINK(""x"")"`);
    assert.equal(csvCell("+91 98765"), "'+91 98765");
    assert.equal(csvCell("-cmd"), "'-cmd");
    assert.equal(csvCell("@SUM(A1)"), "'@SUM(A1)");
    assert.equal(csvCell("\tx"), "'\tx");
  });
  test("ordinary values, and plain numbers, are unchanged", () => {
    assert.equal(csvCell("Ravi"), "Ravi");
    assert.equal(csvCell(-1500), "-1500");
    assert.equal(csvCell("-1500.50"), "-1500.50");
    assert.equal(csvCell("a,b"), `"a,b"`);
    assert.equal(csvCell(null), "");
  });
});

describe("closing and stages", () => {
  test("a close reason is required; Other needs a few words of its own (Q14)", () => {
    assert.equal(closeReasonValue("Fees too high", ""), "Fees too high");
    assert.equal(closeReasonValue("other", "  moved   abroad "), "Other: moved abroad");
    assert.equal(closeReasonValue("other", "no"), "");
    assert.equal(closeReasonValue("", ""), "");
  });
  test("phases have plain names; the lost phase reads Closed (D19)", () => {
    assert.equal(statusLabel("lost"), "Closed");
    assert.equal(statusLabel("new"), "Not contacted yet");
  });
});

describe("intake as a month and year (Q22, D39)", () => {
  test("a stored month reads as Mon YYYY", () => {
    assert.equal(intakeLabel("2027-09-01"), "Sep 2027");
    assert.equal(intakeLabel(null), null);
    assert.equal(intakeLabel("Fall"), null);
  });
  test("a month picker value becomes the first of the month", () => {
    assert.equal(intakeMonthValue("2027-09"), "2027-09-01");
    assert.equal(intakeMonthValue("2027-13"), null);
    assert.equal(intakeMonthValue("Sep 2027"), null);
  });
});

describe("the 24-hour promise (Q17, Q26)", () => {
  const received = "2026-12-01T00:00:00.000Z";
  test("in time, due soon (an alert before the deadline), then missed; nights and weekends count", () => {
    assert.deepEqual(responseDeadline(received, new Date("2026-12-01T10:00:00.000Z")), { state: "ok", hoursLeft: 14 });
    assert.deepEqual(responseDeadline(received, new Date("2026-12-01T19:30:00.000Z")), { state: "soon", hoursLeft: 5 });
    assert.deepEqual(responseDeadline(received, new Date("2026-12-01T23:59:00.000Z")), { state: "soon", hoursLeft: 1 });
    assert.deepEqual(responseDeadline(received, new Date("2026-12-02T00:00:00.000Z")), { state: "missed", hoursLeft: 0 });
    assert.equal(RESPONSE_HOURS, 24);
  });
});

describe("website connection health (D28, D46)", () => {
  const now = Date.parse("2026-12-02T10:00:00.000Z");
  const queue = (minutesAgo: number) => ({ site: "dm", reportedAt: new Date(now - minutesAgo * 60_000).toISOString(), pending: 0, oldestPendingAt: null, rejected: 0, lastError: null });
  test("never reported is a warning of its own", () => {
    assert.equal(siteHealth("dm", null, now).state, "never");
  });
  test("one missed report is not enough to warn; two in a row are", () => {
    assert.equal(siteHealth("dm", queue(4), now).state, "connected");
    assert.equal(siteHealth("dm", queue(9), now).state, "connected", "one 5-minute report missed");
    assert.equal(siteHealth("dm", queue(CONNECTED_WITHIN_MINUTES + 1), now).state, "missed");
  });
});

describe("follow-up times (D23)", () => {
  const now = new Date("2026-12-02T06:30:00.000Z"); // 12:00 IST
  test("a time in the past is refused; now and later are fine", () => {
    assert.equal(istNowLocal(now), "2026-12-02T12:00");
    assert.equal(isPastIst("2026-12-02T11:59", now), true);
    assert.equal(isPastIst("2026-12-02T12:00", now), false);
    assert.equal(isPastIst("2026-12-06T11:00", now), false, "a Sunday is allowed");
  });
});
