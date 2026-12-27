import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AgentToolContext } from "@getpaseo/plugin/server";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type Actor, columnTasks } from "../shared/model";
import { type BoardStore, createBoardStore } from "./store";
import { createTaskviewTools } from "./tools";

const user: Actor = { kind: "user", name: "You" };
let dir: string;
let store: BoardStore;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "taskview-concurrency-"));
  store = createBoardStore({ file: path.join(dir, "board.json") });
  await store.load();
});

afterEach(async () => {
  await store.close();
  await fs.rm(dir, { recursive: true, force: true });
});

function call(name: string, input: object, agentId = "a1") {
  const tool = createTaskviewTools(store).find((candidate) => candidate.name === name)!;
  const ctx = {
    agent: { id: agentId, provider: "codex", title: agentId, workspaceId: null },
  } as unknown as AgentToolContext;
  return tool.execute(tool.input.parse(input), ctx);
}

const create = (title: string) => store.apply({ type: "task.create", fields: { title } }, user);
const order = (columnId: string) => columnTasks(store.snapshot(), columnId).map((task) => task.id);

it("keeps labels that several agents add at once", async () => {
  await create("Shared");
  await Promise.all(
    ["a", "b", "c"].map((label) => call("taskview_update", { id: "T-1", addLabels: [label] }, label)),
  );
  expect(store.snapshot().tasks[0]!.labels.sort()).toEqual(["a", "b", "c"]);
});

it("resolves numeric positions against writes that are still queued", async () => {
  await create("One");
  await create("Two");
  const pending = store.apply(
    { type: "task.create", fields: { title: "Three" }, placement: "top" },
    user,
  );
  const result = await call("taskview_create", { tasks: [{ title: "Four", index: 2 }] });
  await pending;
  expect(result.isError).toBeFalsy();
  expect(order("backlog")).toEqual(["T-3", "T-4", "T-1", "T-2"]);
});

it("places a batch by position, counting the tasks before it", async () => {
  await create("One");
  await call("taskview_create", {
    tasks: [{ title: "A", position: "top" }, { title: "B", index: 2 }, { title: "C" }],
  });
  expect(order("backlog")).toEqual(["T-2", "T-3", "T-1", "T-4"]);
});

it("moves a group that contains tasks from the target column", async () => {
  for (const title of ["1", "2", "3", "4"]) await create(title);
  await call("taskview_move", { ids: ["T-4", "T-1"], column: "Backlog", index: 2 });
  expect(order("backlog")).toEqual(["T-2", "T-4", "T-1", "T-3"]);
});

it("reports a refused op as a tool error and changes nothing", async () => {
  await create("One");
  const before = store.snapshot();
  const result = await call("taskview_move", { ids: ["T-1", "T-9"], column: "done" });
  expect(result).toMatchObject({ isError: true, text: "Task T-9 does not exist" });
  expect(store.snapshot()).toBe(before);
});
