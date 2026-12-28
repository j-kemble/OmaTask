import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { importBoard, readImportRecord } from "../src/importer";
import { type Actor, createDefaultBoard } from "../src/model";
import { applyOp } from "../src/reducer";
import { createBoardStore } from "../src/store";

const user: Actor = { kind: "user", name: "You" };
let home: string;
let data: string;
let source: string;

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "omatask-import-"));
  data = path.join(home, "data");
  source = path.join(home, "paseo", "plugin-data", "taskview", "board.json");
  await fs.mkdir(path.dirname(source), { recursive: true });
  await fs.mkdir(path.join(home, "paseo", "projects"));
});
afterEach(() => fs.rm(home, { recursive: true, force: true }));

/** A board as the plugin saves it: without a list of projects. */
function pluginBoard() {
  const start = { ...createDefaultBoard(), projects: [{ id: "p1", name: "App", path: null }] };
  const ctx = { actor: user, now: "2026-12-24T00:00:00.000Z", newId: () => "x" };
  const fields = { title: "From Paseo", project: { id: "p1", name: "App" } };
  const { board } = applyOp(start, { type: "task.create", fields }, ctx);
  const { projects: _, ...rest } = board;
  return { ...rest, id: "plugin-board", applied: [{ id: "m", revision: 1 }] };
}

async function open() {
  const store = createBoardStore({
    file: path.join(data, "board.json"),
    firstBoard: () => importBoard(source, data),
  });
  await store.load();
  return store;
}

it("imports once, leaves the source alone, and keeps task numbers", async () => {
  const text = JSON.stringify(pluginBoard());
  await fs.writeFile(source, text);
  const folder = path.join(home, "app");
  const listed = (projectId: string, rootPath: string, displayName: string, archivedAt = null) => ({
    projectId,
    rootPath,
    displayName,
    archivedAt,
  });
  await fs.writeFile(
    path.join(home, "paseo", "projects", "projects.json"),
    JSON.stringify([
      listed("p1", folder, "App"),
      listed("p2", path.join(home, "other"), "Other"),
      listed("p3", path.join(home, "paseo", "workspaces", "w"), "Temporary"),
      listed("p4", path.join(home, "again"), "other"),
      listed("p5", `${home}/elsewhere/../app/`, "Same folder"),
      listed("p6", `${home}/scratch/../paseo/workspaces/w`, "Also temporary"),
    ]),
  );

  let store = await open();
  const board = store.snapshot();
  expect(board.id).not.toBe("plugin-board");
  expect(board).toMatchObject({ applied: [], tasks: [{ id: "T-1", title: "From Paseo" }] });
  expect(board.projects).toEqual([
    { id: "p1", name: "App", path: folder },
    { id: "p2", name: "Other", path: path.join(home, "other") },
    { id: "p5", name: "Same folder", path: null },
  ]);
  expect(board.notice).toContain("Imported 1 tasks");
  expect(await fs.readFile(source, "utf8")).toBe(text);
  expect(await readImportRecord(data)).toMatchObject({ from: source, tasks: 1, error: null });
  const next = await store.apply({ type: "task.create", fields: { title: "Next" } }, user);
  expect(next.taskIds).toEqual(["T-2"]);
  await store.close();

  // Neither a restart nor losing the board imports it again.
  store = await open();
  expect(store.snapshot().tasks).toHaveLength(2);
  await store.close();
  await fs.rm(path.join(data, "board.json"));
  store = await open();
  expect(store.snapshot().tasks).toEqual([]);
  await store.close();
});

it("imports projects and tasks when source folders are relative or contain NUL", async () => {
  await fs.writeFile(source, JSON.stringify({
    ...pluginBoard(),
    projects: [{ id: "relative", name: "Relative", path: "." }],
  }));
  await fs.writeFile(path.join(home, "paseo", "projects", "projects.json"), JSON.stringify([
    { projectId: "cwd", rootPath: process.cwd(), displayName: "Current" },
    { projectId: "invalid", rootPath: "/bad\0path", displayName: "Invalid" },
  ]));
  const store = await open();
  try {
    expect(store.snapshot()).toMatchObject({
      tasks: [{ title: "From Paseo" }],
      projects: [
        { id: "relative", path: null },
        { id: "p1", path: null },
        { id: "cwd", path: process.cwd() },
        { id: "invalid", path: null },
      ],
    });
  } finally {
    await store.close();
  }
});

it("starts with an empty board when there is nothing to import, and imports later never", async () => {
  let store = await open();
  expect(store.snapshot()).toMatchObject({ tasks: [], notice: null });
  await store.close();
  await fs.writeFile(source, JSON.stringify(pluginBoard()));
  store = await open();
  expect(store.snapshot().tasks).toEqual([]);
  await store.close();
});

it("says why a damaged board was not imported", async () => {
  await fs.writeFile(source, "{damaged");
  const store = await open();
  expect(store.snapshot().tasks).toEqual([]);
  expect(store.snapshot().notice).toContain("could not be imported");
  expect((await readImportRecord(data))?.error).toBeTruthy();
  await store.close();
});

it("discards unreadable mutation receipts from the source board", async () => {
  await fs.writeFile(source, JSON.stringify({ ...pluginBoard(), applied: "old format" }));
  const store = await open();
  try {
    expect(store.snapshot()).toMatchObject({ applied: [], tasks: [{ title: "From Paseo" }] });
    expect(await readImportRecord(data)).toMatchObject({ tasks: 1, error: null });
  } finally {
    await store.close();
  }
});

it("reports an import that is too large to save after reducing tasks", async () => {
  const note = {
    title: "Large note", body: "é".repeat(50_000),
    createdBy: user, updatedBy: user, createdAt: "", updatedAt: "",
  };
  const notes = Array.from({ length: 220 }, (_, i) => ({ ...note, id: `N-${i + 1}` }));
  const raw = JSON.stringify({ ...pluginBoard(), notes });
  await fs.writeFile(source, raw);
  const store = await open();
  try {
    expect(store.snapshot()).toMatchObject({ tasks: [], notes: [], notice: expect.stringContaining("too large") });
    expect(await readImportRecord(data)).toMatchObject({
      tasks: 0, notes: 0, error: expect.stringContaining("too large"),
    });
    expect(await fs.readFile(source, "utf8")).toBe(raw);
  } finally {
    await store.close();
  }
});

it("imports again after a crash before the board was saved", async () => {
  await fs.writeFile(source, JSON.stringify(pluginBoard()));
  // The first attempt gets as far as reading the source.
  await fs.mkdir(data, { recursive: true });
  expect((await importBoard(source, data))?.board.tasks).toHaveLength(1);
  const store = await open();
  expect(store.snapshot().tasks).toHaveLength(1);
  await store.close();
});
