import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { RECORD_PREEXISTING_EXAMPLES, reportForRecord, type CheckReport, type Issue } from "../editor/checker.ts"

const issue = (n: number, over: Partial<Issue> = {}): Issue => ({
  severity: "warn",
  kind: "contrast",
  device: "desktop",
  width: 1280,
  id: `el.${n}`,
  label: `Text “An element with a fairly long label number ${n}” (on /study-in-somewhere)`,
  message: "Hard to read: contrast 2.1:1, needs at least 4.5:1 (the original coded page already has this problem).",
  fix: "Change the text colour or the background so they differ more (the site's dark text on a light background always passes), or remove the background image.",
  rect: { x: 10, y: 20, w: 300, h: 40 },
  ...over,
})

const report = (issues: Issue[]): CheckReport => ({
  version: 1,
  devices: ["desktop", "tablet", "mobile"],
  widths: { desktop: 1280, tablet: 820, mobile: 390 },
  issues,
  ranAt: "2026-12-08T00:00:00.000Z",
  durationMs: 1,
  stats: { texts: 1, controls: 1, boxes: 1 },
})

describe("the check report stored with a publishing record", () => {
  // A shared design checked on 7 pages at 3 widths: hundreds of the coded design's own problems, a few caused by edits.
  const own = [issue(1, { severity: "block", preexisting: undefined, message: "Some of this text is cut off." }), issue(2, { preexisting: undefined })]
  const old = Array.from({ length: 7 * 3 * 60 }, (_, n) => issue(100 + n, { preexisting: true }))
  const full = report([...old.slice(0, 500), ...own, ...old.slice(500)])

  test("the full report would be refused by the server (over 200,000 characters)", () => {
    assert.ok(JSON.stringify(full).length > 200_000)
  })
  test("the stored copy fits, keeps every issue an edit causes, and counts what it leaves out", () => {
    const stored = reportForRecord(full)
    assert.ok(JSON.stringify(stored).length < 200_000)
    for (const i of own) assert.ok(stored.issues.some((s) => s.id === i.id && s.severity === i.severity), i.id ?? "")
    assert.equal(stored.issues.filter((i) => i.preexisting).length, RECORD_PREEXISTING_EXAMPLES)
    assert.equal(stored.preexistingOmitted, old.length - RECORD_PREEXISTING_EXAMPLES)
    assert.equal(stored.issues.filter((i) => i.severity === "block").length, 1)
  })
  test("a small report is stored as it is", () => {
    const small = report([...own, issue(3, { preexisting: true })])
    const stored = reportForRecord(small)
    assert.equal(stored.issues.length, 3)
    assert.equal(stored.preexistingOmitted, undefined)
  })
})
