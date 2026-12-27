import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

// Load SummaryModel.js (stripping Qt's `.pragma library` directive).
const src = fs
  .readFileSync(path.join(import.meta.dirname, "SummaryModel.js"), "utf8")
  .replace(/^\.pragma\s+library\s*\n/, "");
const ctx = vm.createContext({});
vm.runInContext(src, ctx);

// Parses wrapped summary events from `taskview-cli watch --summary`.
const wrapped = ctx.parseSummaryLine(
  JSON.stringify({
    event: "summary",
    data: {
      revision: 4,
      open: 5,
      overdue: 2,
      dueToday: 1,
      columns: [
        { id: "todo", name: "To do", tone: "muted", done: false, count: 3 },
        { id: "done", name: "Done", tone: "success", done: true, count: 10 },
      ],
    },
  }),
);
assert.equal(wrapped.open, 5);
assert.equal(wrapped.overdue, 2);
assert.equal(wrapped.dueToday, 1);
assert.equal(wrapped.columns.length, 2);
assert.equal(wrapped.columns[0].name, "To do");

// Ignores non-summary events and malformed lines.
assert.equal(ctx.parseSummaryLine('{"event":"board","data":{}}'), null);
assert.equal(ctx.parseSummaryLine("not json"), null);
assert.equal(ctx.parseSummaryLine(""), null);

// Bounds column count, column name length, and numeric counts.
const huge = ctx.parseSummaryLine(
  JSON.stringify({
    event: "summary",
    data: {
      revision: -5,
      open: 99999999,
      overdue: Number.NaN,
      dueToday: 2.9,
      columns: Array.from({ length: 25 }, (_, i) => ({
        id: `c-${i}`,
        name: "A".repeat(120),
        tone: "accent",
        done: false,
        count: -10,
      })),
    },
  }),
);
assert.equal(huge.revision, 0);
assert.equal(huge.open, 99999);
assert.equal(huge.overdue, 0);
assert.equal(huge.dueToday, 2);
assert.equal(huge.columns.length, 12);
assert.equal(huge.columns[0].name.length, 40);
assert.equal(huge.columns[0].count, 0);

// Neutralizes markup before passing dynamic text to shared tooltip sinks.
assert.equal(
  ctx.neutralizeMarkup('<img src="https://example.invalid/x"> & <b>hi</b>'),
  '&lt;img src="https://example.invalid/x"&gt; &amp; &lt;b&gt;hi&lt;/b&gt;',
);

console.log("SummaryModel tests passed");
