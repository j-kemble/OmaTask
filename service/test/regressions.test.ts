import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type Actor, type Board, createDefaultBoard, LIMITS, type Task } from "../src/model";
import { type BoardOpInput, boardOpSchema } from "../src/ops";
import { applyOp } from "../src/reducer";
import { acquireLock } from "../src/lock";
import { createBoardStore } from "../src/store";
import { createCommands } from "../src/commands";

const user: Actor = { kind: "user", name: "You" };
const agent: Actor = { kind: "agent", agentId: "a1", provider: "codex", name: "Agent" };
let dir: string;
let file: string;
let ids = 0;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "omatask-regressions-"));
  file = path.join(dir, "board.json");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await fs.rm(dir, { recursive: true, force: true });
});

function run(board: Board, input: BoardOpInput, actor = user, now = "2026-12-24T00:00:00.000Z") {
  const newId = () => `id-${ids++}-abcdef`;
  return applyOp(board, boardOpSchema.parse(input), { actor, now, newId });
}
function boardWith(count: number, change: (task: Task, index: number) => Task = (task) => task) {
  let board = createDefaultBoard();
  for (let index = 0; index < count; index += 1) {
    board = run(board, { type: "task.create", fields: { title: `Task ${index + 1}` } }).board;
  }
  return { ...board, tasks: board.tasks.map(change) };
}

it("gives a killed owner's lock to exactly one of many contenders", async () => {
  const script = `const { DatabaseSync } = require("node:sqlite");
    globalThis.db = new DatabaseSync(process.argv[1]);
    db.exec("BEGIN EXCLUSIVE"); console.log("held"); setInterval(() => {}, 1000);`;
  const owner = spawn(process.execPath, ["-e", script, `${file}.lock`]);
  await once(owner.stdout, "data");
  await expect(acquireLock(file, 0)).rejects.toThrow(/Another OmaTask/);
  owner.kill("SIGKILL");
  await once(owner, "exit");
  const results = await Promise.allSettled(Array.from({ length: 20 }, () => acquireLock(file, 0)));
  const won = results.filter((result) => result.status === "fulfilled");
  expect(won).toHaveLength(1);
  won[0]!.value.release();
});

it("uses one lock per board whatever TMPDIR or path leads to it", async () => {
  const link = `${dir}-link`;
  await fs.symlink(dir, link);
  try {
    vi.stubEnv("TMPDIR", "/nonexistent/one");
    const lock = await acquireLock(file, 0);
    vi.stubEnv("TMPDIR", "/nonexistent/two");
    await expect(acquireLock(path.join(link, "board.json"), 0)).rejects.toThrow(/Another/);
    lock.release();
    expect(await fs.readdir(dir)).toEqual(["board.json.lock"]);
  } finally {
    await fs.unlink(link);
  }
});

it("opens a board that is too large to send, and keeps the full copy", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const body = "x".repeat(LIMITS.comment);
  const full = boardWith(53, (task, index) => ({
    ...task,
    comments: Array.from({ length: 200 }, (_, n) => ({ id: `${n}`, author: user, body, at: "" })),
    archivedAt: index === 52 ? "2026-01-01T00:00:00.000Z" : null,
    blockedBy: index === 0 ? ["T-53"] : [],
  }));
  await fs.writeFile(file, JSON.stringify(full));
  const store = createBoardStore({ file });
  const board = await store.load();
  expect(Buffer.byteLength(JSON.stringify(board))).toBeLessThan(LIMITS.boardBytes);
  expect(board.tasks).toHaveLength(52);
  expect(board.tasks[0]).toMatchObject({ blockedBy: [] });
  expect(board.tasks[0]!.comments).toHaveLength(10);
  const backup = /\S+\.full-\S+/.exec(store.snapshot().notice!)![0];
  expect(JSON.parse(await fs.readFile(backup, "utf8"))).toEqual(full);
  // The highest ID was archived and removed. It must not come back.
  const op = { type: "task.create", fields: { title: "Next" } } as const;
  expect((await store.apply(op, user)).taskIds).toEqual(["T-54"]);
  await store.close();

  const reopened = createBoardStore({ file });
  await reopened.load();
  const text = reopened.snapshot().notice!;
  expect(text).toContain(backup);
  await reopened.apply({ type: "notice.dismiss", text: "another notice" }, user);
  expect(reopened.snapshot().notice).toBe(text);
  await reopened.apply({ type: "notice.dismiss", text }, user);
  expect(reopened.snapshot().notice).toBeNull();
  await reopened.close();
});

it("applies a repeated mutation once, after a restart and after many others", async () => {
  const create = (title: string) => ({ type: "task.create", fields: { title } }) as const;
  let store = createBoardStore({ file });
  await store.load();
  const boardId = store.snapshot().id;
  const origin = (mutationId: string, since: number) => ({
    origin: { mutationId, boardId, sessionId: "", since, targets: {} },
  });
  const first = origin("m", 0);
  await Promise.all([1, 2].map(() => store.apply(create("Once"), user, first)));
  await store.close();
  store = createBoardStore({ file });
  await store.load();
  expect(store.snapshot().id).toBe(boardId);
  expect(await store.apply(create("Once"), user, first)).toMatchObject({
    revision: 1,
    taskIds: ["T-1"],
  });
  expect(store.snapshot().tasks).toHaveLength(1);

  const move = { type: "task.move", taskId: "T-1", placement: "top" } as const;
  const edit = (id: number) =>
    store.apply(move, user, origin(`e${id}`, store.session().loadedRevision));
  for (let id = 1; id < 200; id += 1) await edit(id);
  expect(store.snapshot().forgotten).toBe(0);
  expect(await store.apply(create("Once"), user, first)).toMatchObject({
    revision: 1,
    taskIds: ["T-1"],
  });
  await edit(200); // "m" is the oldest of 201, so it is forgotten now.
  expect(store.snapshot().applied).toHaveLength(200);
  await expect(store.apply(create("Once"), user, first)).rejects.toThrow(/Too much has changed/);
  expect(store.snapshot().tasks).toHaveLength(1);
  // First sent after the forgotten one, so it is known not to be among them.
  await store.apply(create("Two"), user, origin("n", 1));
  expect(store.snapshot().tasks).toHaveLength(2);
  await store.close();
});

it("refuses a change meant for a board that was replaced", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let store = createBoardStore({ file });
  const { id: boardId } = await store.load();
  await store.close();
  await fs.writeFile(file, "{damaged");
  store = createBoardStore({ file });
  expect((await store.load()).id).not.toBe(boardId);
  await store.apply({ type: "task.create", fields: { title: "New T-1" } }, user);
  const comment = { type: "comment.add", taskId: "T-1", body: "For the old T-1" } as const;
  const options = { origin: { mutationId: "m", boardId, sessionId: "", since: 0, targets: {} } };
  await expect(store.apply(comment, user, options)).rejects.toThrow(/replaced/);
  await store.close();
});

it("keeps a board whose mutation receipts are unreadable", async () => {
  await fs.writeFile(file, JSON.stringify({ ...boardWith(1), applied: ["m1"] }));
  const store = createBoardStore({ file });
  const board = await store.load();
  expect(board.tasks).toHaveLength(1);
  expect(board).toMatchObject({ applied: [], forgotten: board.revision, notice: null });
  await store.close();
});

it("gives a restored backup a new identity", async () => {
  const op = { type: "task.create", fields: { title: "Task" } } as const;
  const open = async () => {
    const store = createBoardStore({ file });
    await store.load();
    return store;
  };
  let store = await open();
  const { id } = store.snapshot();
  const backup = await fs.readFile(file);
  await store.apply(op, user);
  await store.close();
  store = await open();
  expect(store.snapshot().id).toBe(id);
  await store.close();
  await fs.writeFile(file, backup);
  store = await open();
  const restored = store.snapshot().id;
  expect(restored).not.toBe(id);
  await store.close();
  store = await open();
  expect(store.snapshot().id).toBe(restored);
  await store.close();
  await fs.writeFile(file, backup); // The same backup, once more.
  store = await open();
  expect([id, restored]).not.toContain(store.snapshot().id);
  await store.close();
});

it("refuses what a client saw before a full restore, however far the copy has moved on", async () => {
  const create = { type: "task.create", fields: { title: "Task" } } as const;
  const archive: BoardOpInput = { type: "task.archive", taskIds: ["T-1"] };
  const open = async () => {
    const store = createBoardStore({ file });
    await store.load();
    return store;
  };
  let store = await open();
  const backup = await Promise.all([fs.readFile(file), fs.readFile(`${file}.revision`)]);
  await store.apply(create, user);
  const seen = {
    mutationId: "m",
    boardId: store.snapshot().id,
    sessionId: store.session().id,
    since: 1,
    targets: { "T-1": store.snapshot().tasks[0]!.createdAt },
  };
  await store.close();

  store = await open(); // Only a restart: the change is still good.
  await store.apply(archive, user, { origin: seen });
  expect(store.snapshot().tasks[0]!.archivedAt).not.toBeNull();
  await store.close();

  await fs.writeFile(file, backup[0]);
  await fs.writeFile(`${file}.revision`, backup[1]);
  store = await open();
  for (let count = 0; count < 3; count += 1) await store.apply(create, user);
  expect(store.snapshot().id).toBe(seen.boardId);
  await expect(store.apply(archive, user, { origin: seen })).rejects.toThrow(/replaced/);
  await store.close();
  store = await open(); // This session started above what the client saw.
  await expect(store.apply(archive, user, { origin: seen })).rejects.toThrow(/replaced/);
  await store.close();
});

it("frees the lock when a step after taking it fails", async () => {
  vi.spyOn(fs, "chmod").mockRejectedValueOnce(new Error("EPERM"));
  await expect(acquireLock(file, 0)).rejects.toThrow("EPERM");
  (await acquireLock(file, 0)).release();
});

it("removes due dates the calendar cannot show and says so", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const dates = ["0099-02-01", "2026-02-31", "2027-01-04"];
  const old = boardWith(3, (task, index) => ({ ...task, dueDate: dates[index]! }));
  await fs.writeFile(file, JSON.stringify(old));
  const store = createBoardStore({ file });
  await store.load();
  expect(store.snapshot().tasks.map((task) => task.dueDate)).toEqual([null, null, "2027-01-04"]);
  expect(store.snapshot().notice).toContain("T-1 (0099-02-01), T-2 (2026-02-31)");
  await store.close();
});

it("holds the blocker limit after a delta, and lets agents use deltas", async () => {
  const store = createBoardStore({ file });
  await fs.writeFile(file, JSON.stringify(boardWith(LIMITS.blockers + 2)));
  await store.load();
  const update = createCommands(store).find(({ name }) => name === "update")!;
  const call = (input: object) => update.run({ id: "T-1", ...input }, { actor: agent, cwd: "/" });
  const others = Array.from({ length: LIMITS.blockers }, (_, index) => `T-${index + 2}`);
  expect((await call({ addBlockers: others })).isError).toBeFalsy();
  expect(await call({ addBlockers: ["T-52"] })).toMatchObject({
    isError: true,
    text: "A task holds at most 50 blockers",
  });
  expect((await call({ addBlockers: ["T-52"], removeBlockers: ["T-2"] })).isError).toBeFalsy();
  expect(store.snapshot().tasks[0]!.blockedBy).toHaveLength(LIMITS.blockers);
  await store.close();
});

it("records who completed tasks by changing a column", () => {
  const later = "2026-12-25T00:00:00.000Z";
  const done = { type: "column.update", columnId: "backlog", done: true } as const;
  const result = run(boardWith(1), done, agent, later);
  expect(result.taskIds).toEqual(["T-1"]);
  expect(result.board.tasks[0]).toMatchObject({ completedAt: later, updatedAt: later });
  expect(result.board.tasks[0]!.activity.at(-1)).toMatchObject({ actor: agent, at: later });
  const again = run(result.board, { ...done, name: "Finished" }, agent);
  expect(again.taskIds).toEqual(["T-1"]);
  expect(again.board.tasks[0]!.activity).toEqual(result.board.tasks[0]!.activity);
});

it("changes a column's ID with its name and keeps the old ID leading to it", () => {
  const rename = (board: Board, columnId: string, name: string) =>
    run(board, { type: "column.update", columnId, name });
  const { board, columnId } = rename(boardWith(2), "backlog", "Ideas");
  expect(columnId).toBe("ideas");
  expect(board.columns[0]).toMatchObject({ id: "ideas", name: "Ideas" });
  expect(board.tasks.map((task) => task.columnId)).toEqual(["ideas", "ideas"]);

  // Someone who read the board before the rename.
  const late = run(board, { type: "task.create", fields: { title: "Late" }, columnId: "backlog" });
  expect(late.board.tasks.at(-1)!.columnId).toBe("ideas");
  // A new column of the old name must not catch what is meant for the renamed one.
  const again = run(late.board, { type: "column.create", name: "Backlog" });
  expect(again.columnId).toMatch(/^backlog-\w{6}$/);

  expect(rename(board, "ideas", "IDEAS").columnId).toBe("ideas");
  expect(rename(board, "ideas", "Backlog").columnId).toBe("backlog");
  expect(rename(board, "todo", "To do!").columnId).toBe("todo");
  expect(rename(board, "review", "Ideas").columnId).toMatch(/^ideas-\w{6}$/);
  expect(() =>
    run(board, { type: "column.delete", columnId: "ideas", moveTasksTo: "backlog" }),
  ).toThrow(/different column/);
});

it("never gives a deleted column's ID to another column", () => {
  const qa = run(createDefaultBoard(), { type: "column.create", name: "QA" });
  const renamed = run(qa.board, { type: "column.update", columnId: "qa", name: "Tests" });
  const gone = run(renamed.board, { type: "column.delete", columnId: "tests" }).board;
  for (const name of ["QA", "Tests"]) {
    expect(run(gone, { type: "column.create", name }).columnId).toMatch(/^(qa|tests)-\w{6}$/);
  }
  expect(() => run(gone, { type: "column.update", columnId: "qa", name: "X" })).toThrow(/exist/);
});

it("gives a column renamed by an earlier version its new ID on load", async () => {
  const { formerIds: _, ...old } = createDefaultBoard().columns[0]!;
  const { retiredColumnIds: _retired, ...board } = boardWith(1);
  const columns = [{ ...old, name: "Ideas" }, ...board.columns.slice(1)];
  await fs.writeFile(file, JSON.stringify({ ...board, id: "b", columns }));
  for (let round = 0; round < 2; round += 1) {
    const store = createBoardStore({ file });
    const loaded = await store.load();
    expect(loaded.columns.map(({ id }) => id)).toEqual([
      "ideas",
      "todo",
      "in-progress",
      "review",
      "done",
    ]);
    expect(loaded).toMatchObject({ id: "b", notice: null, tasks: [{ columnId: "ideas" }] });
    const move = createCommands(store).find(({ name }) => name === "move")!;
    const moved = await move.run({ ids: ["T-1"], column: "backlog" }, { actor: agent, cwd: "/" });
    expect(moved.text).toBe("Moved T-1 to Ideas (ideas).");
    await store.close();
  }
});
