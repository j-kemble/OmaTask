// Runs the built command against the built service.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

const root = path.join(import.meta.dirname, "..");
let dir: string;
let service: ChildProcess;
let env: Record<string, string>;

function start(): Promise<void> {
  service = spawn(process.execPath, [path.join(root, "dist/omatask-service.mjs")], { env });
  return new Promise((resolve, reject) => {
    service.stdout!.once("data", () => resolve());
    service.once("exit", (code) => reject(new Error(`exit ${code}`)));
  });
}
function run(args: string[], options: { cwd?: string; env?: object; input?: string; keepStdinOpen?: boolean } = {}) {
  return new Promise<{ code: number; out: string; err: string }>((resolve) => {
    const child = execFile(
      process.execPath,
      [path.join(root, "dist/omatask.mjs"), ...args],
      { cwd: options.cwd ?? dir, env: { ...env, ...options.env }, timeout: options.keepStdinOpen ? 2000 : 0 },
      (error, out, err) => resolve({ code: error ? Number(error.code) : 0, out, err }),
    );
    if (!options.keepStdinOpen) child.stdin!.end(options.input ?? "");
  });
}
const json = async (...args: string[]) => JSON.parse((await run([...args, "--json"])).out);

beforeAll(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "omatask-cli-")));
  env = {
    PATH: "/usr/bin",
    HOME: dir,
    OMATASK_SOCKET: path.join(dir, "s.sock"),
    OMATASK_DATA_DIR: path.join(dir, "data"),
    OMATASK_IMPORT_FROM: "",
    OMATASK_AS: "Tester",
  };
  await start();
}, 30_000);
afterAll(async () => {
  service.removeAllListeners("exit");
  service.kill();
  await fs.rm(dir, { recursive: true, force: true });
});

it("creates and edits a task from shell words", async () => {
  await fs.mkdir(path.join(dir, "site", "src"), { recursive: true });
  expect((await run(["projects", "create", "--name", "Site", "--path", "site"])).code).toBe(0);
  const args = ["create", "42", "--labels", "[wip]", "--labels", "true", "--due-date", "2027-01-01", "--description", "-", "--checklist", "one"];
  const made = await run(args, { cwd: path.join(dir, "site", "src"), input: "Line 1\nLine 2\n" });
  expect(made).toMatchObject({ code: 0, err: "" });
  const { tasks } = await json("get", "T-1");
  expect(tasks[0]).toMatchObject({
    title: "42",
    description: "Line 1\nLine 2",
    labels: ["[wip]", "true"],
    dueDate: "2027-01-01",
    project: { name: "Site" },
    createdBy: { kind: "agent", name: "Tester", agentId: "terminal:Tester" },
  });
  const item = tasks[0].checklist[0].id;
  await run(["checklist", "T-1", "--check", item, "--edit", `{"id":"${item}","text":"two"}`]);
  await run(["update", "T-1", "--assignee", "me", "--dueDate", "null"]);
  await run(["move", "T-1", "In progress", "--index", "1"]);
  await run(["comment", "T-1", "Done", "with", "it", "--as", "user"]);
  const { tasks: mine } = await json("list", "--assignee", "me");
  expect(mine).toMatchObject([
    {
      columnId: "in-progress",
      dueDate: null,
      checklist: [{ text: "two", done: true }],
      comments: [{ body: "Done with it", author: { kind: "user", name: "You" } }],
    },
  ]);
});

it("creates several from JSON, and nothing when one is wrong", async () => {
  const before = (await json("list")).total;
  const good = await run(["create", '{"tasks":[{"title":"A"},{"title":"B","project":null}]}']);
  expect(good.code).toBe(0);
  const bad = await run(["create", '{"tasks":[{"title":"C"},{"title":"D","column":"nope"}]}']);
  expect(bad).toMatchObject({ code: 1, out: "" });
  expect(bad.err).toContain('Column "nope" does not exist');
  expect((await json("list")).total).toBe(before + 2);
});

it("reads positional titles from stdin and rejects conflicting arguments", async () => {
  const created = await run(["create", "-", "--json"], { input: "Title from stdin\n" });
  expect(created.code).toBe(0);
  expect((await json("list", "--query", "Title from stdin")).tasks[0].title).toBe("Title from stdin");
  for (const args of [
    ["archive", "T-1", "archive", "--action", "delete"],
    ["update", "T-1", "--ID", "T-2", "--title", "Different target"],
    ["update", "T-1", "--due-date", "2027-02-01", "--dueDate", "2027-03-01"],
    ["create", "No description", "--description", "--json"],
  ]) expect((await run(args)).code, args.join(" ")).toBe(1);
});

it("rejects invalid syntax without waiting for stdin to close", async () => {
  for (const [args, message] of [
    [["create", "-", "extra"], "Unexpected"],
    [["create", "-", "--TITLE", "duplicate"], "already given positionally"],
    [["create", "title", "--title", "-"], "already given positionally"],
  ] as const) {
    const result = await run([...args], { keepStdinOpen: true });
    expect(result.code).toBe(1);
    expect(result.err).toContain(message);
  }
});

it("preserves the order of repeated array options across spelling variants", async () => {
  const { taskIds: [id] } = await json("create", "Array options",
    "--labels", "one", "--LABELS", "two", "--labels", "three");
  expect((await json("get", id)).tasks[0].labels).toEqual(["one", "two", "three"]);
});

it("reports only requested deletions when surviving tasks lose a blocker", async () => {
  const { taskIds: [blocker] } = await json("create", "Blocker to delete");
  const { taskIds: [dependent] } = await json("create", "Surviving dependent", "--blocked-by", blocker);
  const deleted = await run(["archive", blocker, "delete"]);
  expect(deleted).toEqual({ code: 0, out: `Deleted: ${blocker}.\n`, err: "" });
  expect((await json("get", dependent)).tasks).toMatchObject([{ id: dependent, blockedBy: [] }]);
});

it("reports changed and already-matching tasks when archiving and restoring", async () => {
  const { taskIds: [first, second] } = await json("create", JSON.stringify({
    tasks: [{ title: "Archive first" }, { title: "Archive second" }],
  }));
  const action = async (verb: string, ids: string[], out: string) => {
    expect(await run(["archive", ...ids, verb])).toEqual({ code: 0, out: out + "\n", err: "" });
  };
  await action("archive", [first], `Archived: ${first}.`);
  await action("archive", [first, second], `Archived: ${second}.\nAlready archived: ${first}.`);
  await action("archive", [first, second], `Already archived: ${first}, ${second}.`);
  await action("restore", [first], `Restored: ${first}.`);
  await action("restore", [first, second], `Restored: ${second}.\nAlready active: ${first}.`);
  await action("restore", [first, second], `Already active: ${first}, ${second}.`);
});

it("reads a board whose text has Unicode line separators in it", async () => {
  const description = "one\u2028two\u2029three";
  const created = await run(["create", JSON.stringify({ tasks: [{ title: "Separators", description }] })]);
  expect(created).toMatchObject({ code: 0, err: "" });
  const board = await run(["board"]);
  expect(board).toMatchObject({ code: 0, err: "" });
  expect(board.out).toContain(description);
  expect(() => JSON.parse(board.out)).not.toThrow();
});

it("explains mistakes and exits with 1", async () => {
  const errors: [string[], RegExp][] = [
    [["list", "--colum", "todo"], /Unknown option --colum/],
    [["frobnicate"], /Unknown command/],
    [["create", "Fix", "it"], /quotes/],
    [["move", "T-1"], /Usage/],
    [["get", "T-99"], /not found/],
    [["update", "T-1", "--due-date", "tomorrow"], /real date/],
    [["update", "T-1", "--assignee", "Nobody"], /Nobody on the board/],
    [["update", "T-1", "--project", "Nope"], /projects create/],
    [["create", "{oops"], /not valid JSON/],
    [["comment", "T-1", "--body"], /needs a value/],
  ];
  for (const [args, message] of errors) {
    const result = await run(args);
    expect(result.err, args.join(" ")).toMatch(message);
    expect(result.code).toBe(1);
  }
});

it("helps with and without a command", async () => {
  expect((await run([])).out).toContain("omatask list");
  expect((await run(["help", "create"])).out).toContain("--due-date TEXT");
  expect((await run(["move", "--help"])).out).toContain("--before-id");
  expect((await run(["help", "nope"])).code).toBe(1);
});

it("keeps notes safe from blind overwrites", async () => {
  await run(["notes-write", "create", "--title", "N", "--body", "a"]);
  await run(["notes-write", "update", "--id", "N-1", "--append", "b"]);
  const blind = await run(["notes-write", "update", "--id", "N-1", "--body", "c"]);
  expect(blind.err).toContain("ifUpdatedAt is required");
  expect((await json("notes-read", "N-1")).notes[0].body).toBe("a\nb");
});

it("watches, survives a restart of the service, and says when it is down", async () => {
  const child = spawn(process.execPath, [path.join(root, "dist/omatask.mjs"), "watch", "--summary"], { env });
  const first = await new Promise<Buffer>((resolve) => child.stdout.once("data", resolve));
  expect(JSON.parse(first.toString()).event).toBe("summary");
  const ended = new Promise((resolve) => child.once("exit", resolve));
  const board = (await run(["board"])).out;
  service.removeAllListeners("exit");
  const exited = new Promise((resolve) => service.once("exit", resolve));
  service.kill();
  expect(await exited).toBe(0);
  expect(await ended).toBe(1);
  const down = await run(["list"]);
  expect(down).toMatchObject({ code: 1, err: expect.stringContaining("not running") });
  await start();
  expect((await run(["board"])).out).toBe(board);
  expect((await run(["status"])).out).toContain(path.join(dir, "data"));
});

it("pauses and resumes tasks, hiding paused tasks from list by default", async () => {
  const { taskIds: [id] } = await json("create", "Someday task");
  expect(await run(["pause", id])).toEqual({ code: 0, out: `Paused: ${id}.\n`, err: "" });
  expect(await run(["pause", id])).toEqual({ code: 0, out: `Already paused: ${id}.\n`, err: "" });

  const defaultList = await run(["list", "--query", "Someday task"]);
  expect(defaultList.code).toBe(0);
  expect(defaultList.out).not.toContain(id);

  const includedList = await run(["list", "--query", "Someday task", "--include-paused", "true"]);
  expect(includedList.code).toBe(0);
  expect(includedList.out).toContain(id);
  expect(includedList.out).toContain("[paused]");

  const detail = await run(["get", id]);
  expect(detail.code).toBe(0);
  expect(detail.out).toContain("Status: paused");
  expect(detail.out).toContain("Paused:");

  expect(await run(["pause", id, "resume"])).toEqual({ code: 0, out: `Resumed: ${id}.\n`, err: "" });
  expect(await run(["pause", id, "resume"])).toEqual({ code: 0, out: `Already active: ${id}.\n`, err: "" });

  const resumedList = await run(["list", "--query", "Someday task"]);
  expect(resumedList.code).toBe(0);
  expect(resumedList.out).toContain(id);
  expect(resumedList.out).not.toContain("[paused]");
});
