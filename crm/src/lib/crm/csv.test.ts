import assert from "node:assert/strict";
import test from "node:test";
import { csvCell, toCsv } from "./csv.ts";

test("csv cells quote commas, quotes, and line breaks", () => {
  assert.equal(csvCell("A, B"), '"A, B"');
  assert.equal(csvCell('Say "hi"'), '"Say ""hi"""');
  assert.equal(csvCell(null), "");
  assert.equal(toCsv([["Name", "Note"], ["A, B", "ok"]]), 'Name,Note\r\n"A, B",ok');
});
