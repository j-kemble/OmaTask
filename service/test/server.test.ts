import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readLines } from "../src/client";
import { createCommands } from "../src/commands";
import type { Actor } from "../src/model";
import { type BoardServer, MAX_ANSWERING, MAX_REQUEST_BYTES, startServer } from "../src/server";
import { type BoardStore, createBoardStore } from "../src/store";

const agent: Actor = { kind: "agent", agentId: "a1", name: "Agent" };
let dir: string;
let socketPath: string;
let store: BoardStore;
let server: BoardServer;
let clock: Date;
const sockets: net.Socket[] = [];

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "omatask-server-"));
  socketPath = path.join(dir, "run", "s.sock");
  store = createBoardStore({ file: path.join(dir, "board.json") });
  await store.load();
  clock = new Date(2026, 11, 24, 12);
  server = await startServer({
    socketPath,
    store,
    commands: createCommands(store),
    info: { version: "0", dataDir: dir, import: null },
    now: () => clock,
  });
});
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await server.close();
  await store.close();
  await fs.rm(dir, { recursive: true, force: true });
});

/** A client that hands out the messages it gets one by one. */
async function connect(at = socketPath) {
  const socket = net.connect(at);
  sockets.push(socket);
  const messages: any[] = [];
  const waiting: ((message: any) => void)[] = [];
  readLines(socket, (line) => {
    const message = JSON.parse(line);
    const next = waiting.shift();
    if (next) next(message);
    else messages.push(message);
  });
  const send = (message: unknown) => socket.write(`${JSON.stringify(message)}\n`);
  const next = (): Promise<any> =>
    messages.length ? Promise.resolve(messages.shift()) : new Promise((resolve) => waiting.push(resolve));
  return { socket, send, next, messages };
}
const create = (title: string) => ({ type: "task.create", fields: { title } }) as const;

it("is private to the user, and refuses a second server", async () => {
  expect((await fs.stat(socketPath)).mode & 0o777).toBe(0o600);
  expect((await fs.stat(path.dirname(socketPath))).mode & 0o777).toBe(0o700);
  const options = { socketPath, store, commands: [], info: { version: "0", dataDir: dir, import: null } };
  await expect(startServer(options)).rejects.toThrow(/Another process/);
});

it("preserves regular files and symlinks at a configured socket path", async () => {
  const file = path.join(dir, "keep.txt");
  const link = path.join(dir, "link.sock");
  await fs.writeFile(file, "keep me");
  await fs.symlink(file, link);
  const options = { store, commands: [], info: { version: "0", dataDir: dir, import: null } };
  for (const occupiedPath of [file, link]) {
    await expect(startServer({ ...options, socketPath: occupiedPath })).rejects.toThrow(/Refusing to replace/);
  }
  expect(await fs.readFile(file, "utf8")).toBe("keep me");
  expect(await fs.readlink(link)).toBe(file);
});

it("answers requests and names what is wrong with them", async () => {
  const { send, next, socket } = await connect();
  send({ id: "a", method: "hello" });
  expect(await next()).toMatchObject({ id: "a", result: { protocol: 1, dataDir: dir } });
  send({ id: 1, method: "apply", params: { op: create("One") } });
  expect(await next()).toEqual({ id: 1, result: { revision: 1, taskIds: ["T-1"] } });
  send({ id: 2, method: "board.get" });
  expect((await next()).result.board.tasks[0]).toMatchObject({ createdBy: { kind: "user" } });
  const codeOf = async (method: string, params: object = {}) => {
    send({ id: 3, method, params });
    return (await next()).error?.code;
  };
  expect(await codeOf("nope")).toBe("unknown_method");
  expect(await codeOf("apply", { op: { type: "nope" } })).toBe("invalid");
  expect(await codeOf("apply", { op: { type: "task.archive", taskIds: ["T-9"] } })).toBe("refused");
  expect(await codeOf("apply", { op: create("x".repeat(301)) })).toBe("refused");
  expect(await codeOf("subscribe", { topics: ["nope"] })).toBe("invalid");
  socket.write("not json\n");
  expect(await next()).toMatchObject({ id: null, error: { code: "invalid" } });
});

it("reads requests that arrive in pieces, and several in one piece", async () => {
  const { socket, next } = await connect();
  const line = Buffer.from(`${JSON.stringify({ id: 1, method: "apply", params: { op: create("Zoë 🎈") } })}\n`);
  for (const byte of line) socket.write(Buffer.from([byte]));
  expect((await next()).result.taskIds).toEqual(["T-1"]);
  expect(store.snapshot().tasks[0]!.title).toBe("Zoë 🎈");
  socket.write('{"id":2,"method":"hello"}\n{"id":3,"method":"hello"}\n');
  expect([(await next()).id, (await next()).id].sort()).toEqual([2, 3]);
});

it("accepts a BOM and rejects malformed UTF-8 with the readable request ID", async () => {
  const { socket, next } = await connect();
  socket.write('\uFEFF{"id":"bom","method":"hello"}\n');
  expect(await next()).toMatchObject({ id: "bom", result: { protocol: 1 } });
  socket.write(Buffer.concat([
    Buffer.from('{"id":1,"method":"apply","params":{"op":{"type":"task.create","fields":{"title":"'),
    Buffer.from([0xff]),
    Buffer.from('"}}}}\n'),
  ]));
  expect(await next()).toMatchObject({
    id: 1,
    error: { code: "invalid", message: expect.stringContaining("UTF-8") },
  });
  expect(store.snapshot().tasks).toEqual([]);
});

it("still answers a client that has closed its side", async () => {
  const { socket, next } = await connect();
  socket.end('{"id":1,"method":"hello"}\n');
  expect((await next()).id).toBe(1);
});

it("acknowledges each pipelined subscription before sending its initial event", async () => {
  const { socket, next } = await connect();
  socket.write([
    { id: 1, method: "hello" },
    { id: 2, method: "subscribe", params: { topics: ["summary"] } },
    { id: 3, method: "subscribe", params: { topics: ["board"] } },
  ].map((message) => JSON.stringify(message)).join("\n") + "\n");
  expect(await next()).toMatchObject({ id: 1 });
  expect(await next()).toEqual({ id: 2, result: { topics: ["summary"] } });
  expect(await next()).toMatchObject({ event: "summary" });
  expect(await next()).toEqual({ id: 3, result: { topics: ["board"] } });
  expect(await next()).toMatchObject({ event: "board", data: { change: null } });
});

it("sends the deferred initial event before processing a pipelined re-subscription", async () => {
  const { socket, next } = await connect();
  // The acknowledgement is larger than the socket write buffer's high-water mark.
  const id = "s".repeat(128 * 1024 + 17);
  socket.end([
    { id, method: "subscribe", params: { topics: ["summary"] } },
    { id: 2, method: "subscribe", params: { topics: ["board"] } },
  ].map((message) => JSON.stringify(message)).join("\n") + "\n");
  const ack = await next();
  expect(ack.id === id).toBe(true);
  expect(ack.result).toEqual({ topics: ["summary"] });
  expect(await next()).toMatchObject({ event: "summary" });
  expect(await next()).toEqual({ id: 2, result: { topics: ["board"] } });
  expect(await next()).toMatchObject({ event: "board", data: { change: null } });
});

it("contains a subscription write failure to the affected connection", async () => {
  const failure = vi.spyOn(store, "snapshotText").mockImplementationOnce(() => {
    throw new Error("Could not serialize snapshot");
  });
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const { socket, send, next } = await connect();
    const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
    send({ id: 1, method: "subscribe", params: { topics: ["board"] } });
    expect(await next()).toEqual({ id: 1, result: { topics: ["board"] } });
    await closed;
    expect(log).toHaveBeenCalledWith(expect.stringContaining("subscription"), expect.any(Error));
    const other = await connect();
    other.send({ id: 2, method: "subscribe", params: { topics: ["board"] } });
    expect(await other.next()).toEqual({ id: 2, result: { topics: ["board"] } });
    expect(await other.next()).toMatchObject({ event: "board" });
  } finally {
    failure.mockRestore();
    log.mockRestore();
  }
});

it("merges array options with different spellings in direct command requests", async () => {
  const { send, next } = await connect();
  send({
    id: 1, method: "command", params: {
      command: "create", caller: { name: "Test", cwd: dir },
      args: { title: "Aliases", labels: ["first"], LABELS: ["second"] },
    },
  });
  expect(await next()).toMatchObject({ id: 1, result: { data: { taskIds: ["T-1"] } } });
  expect(store.snapshot().tasks[0]?.labels).toEqual(["first", "second"]);
});

it("closes the connection on an endless request", async () => {
  const { socket } = await connect();
  const closed = new Promise((resolve) => socket.on("close", resolve));
  socket.on("error", () => {});
  socket.write("x".repeat(MAX_REQUEST_BYTES + 1));
  await closed;
});

it("sends the board at once and after changes, with what changed and by whom", async () => {
  const { send, next } = await connect();
  send({ id: 1, method: "subscribe", params: { topics: ["board"] } });
  expect(await next()).toEqual({ id: 1, result: { topics: ["board"] } });
  expect(await next()).toMatchObject({ event: "board", data: { change: null, board: { revision: 0 } } });
  await store.apply(create("One"), agent);
  expect((await next()).data).toMatchObject({
    change: { taskIds: ["T-1"], noteIds: [], byAgent: ["T-1"] },
    board: { revision: 1 },
    session: store.session(),
  });
  send({ id: 2, method: "apply", params: { op: { type: "note.create", body: "Hi" } } });
  const both = [await next(), await next()];
  expect(both.find((message) => message.event)?.data.change).toEqual({ taskIds: [], noteIds: ["N-1"], byAgent: [] });
  send({ id: 3, method: "subscribe", params: { topics: [] } });
  await next();
  await store.apply(create("Two"), agent);
  send({ id: 4, method: "hello" });
  expect((await next()).id).toBe(4);
});

it("gives a slow reader the latest board and everything that changed", async () => {
  await store.apply({ type: "note.create", body: "x".repeat(50_000) }, agent);
  for (let index = 0; index < 20; index += 1) {
    await store.apply({ type: "note.create", body: "x".repeat(50_000) }, agent);
  }
  const { socket, send, next, messages } = await connect();
  send({ id: 1, method: "subscribe", params: { topics: ["board"] } });
  await next();
  await next();
  socket.pause();
  for (let index = 1; index <= 30; index += 1) await store.apply(create(`${index}`), agent);
  socket.resume();
  const seen = new Set<string>();
  let events = 0;
  for (let revision = 0; revision < store.snapshot().revision; events += 1) {
    const { data } = await next();
    expect(data.board.revision).toBeGreaterThan(revision);
    revision = data.board.revision;
    for (const id of data.change.taskIds) seen.add(id);
  }
  expect(events).toBeLessThan(30);
  expect(seen.size).toBe(30);
  expect(messages).toEqual([]);
});

it("reports surviving tasks whose references are changed by another operation", async () => {
  await store.apply(create("Blocker"), agent);
  await store.apply({ type: "task.create", fields: { title: "Waiting", blockedBy: ["T-1"] } }, agent);
  const { send, next } = await connect();
  send({ id: 1, method: "subscribe", params: { topics: ["board"] } });
  await next();
  await next();
  await store.apply({ type: "task.delete", taskIds: ["T-1"] }, agent);
  expect((await next()).data.change).toEqual({
    taskIds: ["T-1", "T-2"], noteIds: [], byAgent: ["T-1", "T-2"],
  });
});

it("leaves requests waiting while their client does not read the answers", async () => {
  for (let index = 0; index < 20; index += 1) {
    await store.apply({ type: "note.create", body: "x".repeat(50_000) }, agent);
  }
  const boards = vi.spyOn(store, "snapshotText");
  const slow = await connect();
  slow.socket.pause();
  const ids = Array.from({ length: 40 }, (_, id) => id);
  for (const id of ids) slow.send({ id, method: "board.get" });
  await vi.waitFor(() => expect(boards).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(boards.mock.calls.length).toBeLessThanOrEqual(MAX_ANSWERING);

  // Others are served meanwhile, and the slow one gets every answer once it reads.
  const other = await connect();
  other.send({ id: 1, method: "hello" });
  expect((await other.next()).id).toBe(1);
  slow.socket.resume();
  const answered: number[] = [];
  for (const _ of ids) answered.push((await slow.next()).id);
  expect(answered.sort((a, b) => a - b)).toEqual(ids);
});

it("does not start the waiting requests of a client that is gone", async () => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const applied = vi.spyOn(store, "apply").mockImplementation(async () => {
    await gate;
    return { board: store.snapshot(), revision: store.snapshot().revision, taskIds: [] };
  });
  const { socket, send } = await connect();
  for (let id = 0; id < MAX_ANSWERING * 3; id += 1) {
    send({ id, method: "apply", params: { op: create(`${id}`) } });
  }
  await vi.waitFor(() => expect(applied).toHaveBeenCalledTimes(MAX_ANSWERING));
  const closed = new Promise((resolve) => socket.once("close", resolve));
  socket.destroy();
  await closed;
  release();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(applied).toHaveBeenCalledTimes(MAX_ANSWERING);
});

it("answers many requests in one piece from a client that then closes its side", async () => {
  const { socket, next } = await connect();
  const count = MAX_ANSWERING * 3;
  const good = Array.from({ length: count }, (_, id) => JSON.stringify({ id, method: "hello" }));
  socket.end(`${good.join("\n")}\n${"not json\n".repeat(2000)}`);
  let answered = 0;
  for (let index = 0; index < count + 2000; index += 1) if ((await next()).id !== null) answered += 1;
  expect(answered).toBe(count);
});

it("sends a summary only when its numbers change", async () => {
  const due = (dueDate: string) => ({ type: "task.create", fields: { title: "Due", dueDate } }) as const;
  await store.apply(due("2026-12-23"), agent);
  await store.apply(due("2026-12-24"), agent);
  const { send, next } = await connect();
  send({ id: 1, method: "subscribe", params: { topics: ["summary"] } });
  await next();
  expect((await next()).data).toMatchObject({ open: 2, overdue: 1, dueToday: 1 });
  await store.apply({ type: "task.update", taskId: "T-1", fields: { title: "Other" } }, agent);
  await store.apply({ type: "task.move", taskId: "T-1", columnId: "done" }, agent);
  expect((await next()).data).toMatchObject({ open: 1, overdue: 0, revision: 4 });
  clock = new Date(2026, 11, 25, 0, 1);
  await store.apply({ type: "task.update", taskId: "T-1", fields: { title: "Again" } }, agent);
  expect((await next()).data).toMatchObject({ overdue: 1, dueToday: 0 });
});

it("sends new counts when the day changes, without any edit", async () => {
  const other = await startServer({
    socketPath: path.join(dir, "day.sock"),
    store,
    commands: [],
    info: { version: "0", dataDir: dir, import: null },
    now: () => clock,
    dayCheckMs: 10,
  });
  try {
    await store.apply({ type: "task.create", fields: { title: "A", dueDate: "2026-12-24" } }, agent);
    const { send, next } = await connect(path.join(dir, "day.sock"));
    send({ id: 1, method: "subscribe", params: { topics: ["summary"] } });
    await next();
    expect((await next()).data).toMatchObject({ dueToday: 1, overdue: 0 });
    clock = new Date(2026, 11, 25, 0, 1);
    expect((await next()).data).toMatchObject({ dueToday: 0, overdue: 1 });
    clock = new Date(2026, 11, 26, 0, 1);
    expect((await next()).data).toMatchObject({ dueToday: 0, overdue: 1 });
  } finally {
    await other.close();
  }
});
