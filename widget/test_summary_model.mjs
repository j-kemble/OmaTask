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

// Parses wrapped summary events from `omatask watch --summary`.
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
// The vm context has its own Array prototype, so compare through JSON.
assert.deepEqual(JSON.parse(JSON.stringify(wrapped.columns)), [
  { name: "To do", tone: "muted", done: false, count: 3 },
  { name: "Done", tone: "success", done: true, count: 10 },
]);

// Ignores other events, bare payloads without the event name, and malformed lines.
assert.equal(ctx.parseSummaryLine('{"event":"board","data":{}}'), null);
assert.equal(ctx.parseSummaryLine('{"open":1,"overdue":0,"dueToday":0,"columns":[]}'), null);
assert.equal(ctx.parseSummaryLine('{"event":"summary"}'), null);
assert.equal(ctx.parseSummaryLine('{"event":"summary","data":[]}'), null);
assert.equal(ctx.parseSummaryLine("not json"), null);
assert.equal(ctx.parseSummaryLine(""), null);
assert.equal(ctx.parseSummaryLine(42), null);

// Rejects lines longer than the limit before parsing them.
const longLine = JSON.stringify({
  event: "summary",
  data: { open: 1, columns: [{ name: "x".repeat(70000), tone: "muted", done: false, count: 1 }] },
});
assert.equal(ctx.parseSummaryLine(longLine), null);
assert.equal(ctx.parseSummaryLine(" ".repeat(65536) + '{"event":"summary","data":{}}'), null);

// Malformed fields never invoke coercion hooks or create a row for an array.
const malformed = ctx.parseSummaryLine(JSON.stringify({
  event: "summary",
  data: {
    open: { toString: null },
    columns: [[], { name: { toString: null }, done: "false", count: "7" }],
  },
}));
assert.equal(malformed.open, 0);
assert.deepEqual(JSON.parse(JSON.stringify(malformed.columns)), [
  { name: "", tone: "", done: false, count: 0 },
]);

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
assert.equal(huge.open, 99999);
assert.equal(huge.overdue, 0);
assert.equal(huge.dueToday, 2);
assert.equal(huge.columns.length, 12);
assert.equal(huge.columns[0].name.length, 40);
assert.equal(huge.columns[0].count, 0);

// Tabs and newlines in names cannot break a row.
const oneLine = ctx.parseSummaryLine(
  JSON.stringify({
    event: "summary",
    data: { open: 0, columns: [{ name: "a\nb\tc", tone: "muted", done: false, count: 0 }] },
  }),
);
assert.equal(oneLine.columns[0].name, "a b c");

const nameBoundary = "a".repeat(39);
const emojiNames = ctx.parseSummaryLine(JSON.stringify({
  event: "summary",
  data: { columns: [{ name: nameBoundary + "🎈" }, { name: nameBoundary.slice(1) + "🎈!" }] },
}));
assert.equal(emojiNames.columns[0].name, nameBoundary);
assert.equal(emojiNames.columns[1].name, nameBoundary.slice(1) + "🎈");

// Tone colours: known tones map to a hex value, the rest to "" (muted).
assert.equal(ctx.toneHex("danger"), "#f7768e");
assert.equal(ctx.toneHex("accent"), "");
assert.equal(ctx.toneHex("nonsense"), "");

console.log("SummaryModel tests passed");
