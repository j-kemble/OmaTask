import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type Actor, type Board, columnTasks, createDefaultBoard } from "../src/model";
import { type BoardOp, type BoardOpInput, boardOpSchema } from "../src/ops";
import { applyOp } from "../src/reducer";
import { acquireLock } from "../src/lock";
import { createBoardStore } from "../src/store";
import { createCommands } from "../src/commands";

const user: Actor = { kind: "user", name: "You" };
const agent: Actor = { kind: "agent", agentId: "a1", provider: "codex", name: "Agent" };
const now = "2026-12-24T00:00:00.000Z";
let dir: string;
let file: string;
let ids = 0;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "taskview-safety-"));
  file = path.join(dir, "board.json");
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

function run(board: Board, input: BoardOpInput, actor = user): Board {
  const newId = () => `id-${ids++}-abcdef`;
  return applyOp(board, boardOpSchema.parse(input), { actor, now, newId }).board;
}
const create = (title: string): BoardOp => ({ type: "task.create", fields: { title } });
function context(signal = new AbortController().signal) {
  return { actor: agent, cwd: "/", signal };
}

it("merges list changes and refuses text that changed underneath", () => {
  let board = run(createDefaultBoard(), create("Task"));
  board = run(board, { type: "task.update", taskId: "T-1", addLabels: ["agent"] }, agent);
  board = run(board, { type: "task.update", taskId: "T-1", addLabels: ["ui"] });
  expect(board.tasks[0]!.labels).toEqual(["agent", "ui"]);

  const description = { fields: { description: "agent text" } };
  board = run(board, { type: "task.update", taskId: "T-1", ...description }, agent);
  const stale = { fields: { description: "my text" }, expect: { description: "" } };
  expect(() => run(board, { type: "task.update", taskId: "T-1", ...stale })).toThrow(/changed/);
});

it("moves within the current column when none is given", () => {
  let board = run(createDefaultBoard(), create("Task"));
  board = run(board, { type: "task.move", taskId: "T-1", columnId: "review" }, agent);
  board = run(board, { type: "task.move", taskId: "T-1", placement: "top" });
  expect(board.tasks[0]!.columnId).toBe("review");
});

it("allows one owner per board file and recovers from a dead one", async () => {
  const first = await acquireLock(file);
  await expect(acquireLock(file, 0)).rejects.toThrow(/Another Task View/);
  const waiting = acquireLock(file, 2000);
  first.release();
  (await waiting).release();
  (await acquireLock(file, 0)).release();
});

it("repairs a low task number and sets aside a board that contradicts itself", async () => {
  const board = run(createDefaultBoard(), create("Task"));
  await fs.writeFile(file, JSON.stringify({ ...board, nextTaskNumber: 1 }));
  const repaired = createBoardStore({ file });
  await repaired.load();
  expect((await repaired.apply(create("Next"), user)).taskIds).toEqual(["T-2"]);
  await repaired.close();

  await fs.writeFile(file, JSON.stringify({ ...board, tasks: [...board.tasks, ...board.tasks] }));
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const replaced = createBoardStore({ file });
  await replaced.load();
  const backup = /\S+\.corrupt-\S+/.exec(replaced.snapshot().notice!)![0];
  expect(await fs.readFile(backup, "utf8")).toContain("T-1");
  await replaced.close();
  log.mockRestore();
});

it("does not save a canceled tool call", async () => {
  const store = createBoardStore({ file });
  await store.load();
  const cancel = new AbortController();
  const tool = createCommands(store).find(({ name }) => name === "create")!;
  const call = tool.run({ tasks: [{ title: "Late" }] }, context(cancel.signal));
  cancel.abort();
  await expect(call).rejects.toThrow(/canceled/);
  expect(store.snapshot().tasks).toEqual([]);
  await store.close();
});

it("gives agents clear placement, paging, names, and comment deletion", async () => {
  const store = createBoardStore({ file });
  await store.load();
  const tools = createCommands(store);
  const call = (name: string, input: object) => {
    const tool = tools.find((candidate) => candidate.name === name)!;
    return tool.run(input, context());
  };
  await call("create", { tasks: [{ title: "1" }, { title: "2" }, { title: "3" }] });
  const both = await call("move", {
    ids: ["T-1"],
    column: "backlog",
    beforeId: "T-2",
    afterId: "T-3",
  });
  expect(both).toMatchObject({ isError: true, text: expect.stringContaining("only one") });
  expect((await call("list", { limit: 2 })).text).toContain("offset 2");
  const rest = await call("list", { limit: 2, offset: 2 });
  expect(rest.text).toContain("T-3");
  expect(rest.text).not.toContain("T-1 ");

  await call("columns", { action: "update", column: "backlog", name: "Ideas" });
  await call("columns", { action: "create", name: "Backlog" });
  await call("move", { ids: ["T-1"], column: "Backlog" });
  const added = store.snapshot().columns.at(-1)!;
  expect(columnTasks(store.snapshot(), added.id).map((task) => task.id)).toEqual(["T-1"]);

  await call("comment", { id: "T-1", body: "Hi" });
  const deleteId = store.snapshot().tasks.find(({ id }) => id === "T-1")!.comments[0]!.id;
  await call("comment", { id: "T-1", deleteId });
  expect(store.snapshot().tasks.find(({ id }) => id === "T-1")!.comments).toEqual([]);
  await store.close();
});
