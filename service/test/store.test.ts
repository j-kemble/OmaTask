import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "../src/model";
import { BoardError } from "../src/reducer";
import { dataDir, importSource, socketPath } from "../src/paths";
import { createBoardStore } from "../src/store";

const USER: Actor = { kind: "user", name: "You" };

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "omatask-store-test-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("paths", () => {
  it("follows the overrides, then XDG, and ignores relative XDG folders", () => {
    expect(dataDir({ OMATASK_DATA_DIR: "/custom", XDG_DATA_HOME: "/data" })).toBe("/custom");
    expect(dataDir({ XDG_DATA_HOME: "/data" })).toBe("/data/omatask");
    expect(dataDir({ XDG_DATA_HOME: "data" })).toBe(path.join(os.homedir(), ".local/share/omatask"));
    expect(socketPath({ OMATASK_SOCKET: "/s.sock" })).toBe("/s.sock");
    expect(socketPath({ XDG_RUNTIME_DIR: "/run/user/7" })).toBe("/run/user/7/omatask/omatask.sock");
    expect(importSource({ OMATASK_IMPORT_FROM: "" })).toBeNull();
    expect(importSource({ PASEO_HOME: "/p" })).toBe("/p/plugin-data/taskview/board.json");
  });
});

describe("server/store", () => {
  it("starts with default board on first run and persists round trip with 0700/0600 modes", async () => {
    const dataDir = path.join(tmpDir, "nested", "omatask");
    const file = path.join(dataDir, "board.json");

    const store = createBoardStore({ file });
    const initial = await store.load();
    expect(initial.revision).toBe(0);
    expect(initial.columns.map((c) => c.id)).toEqual([
      "backlog",
      "todo",
      "in-progress",
      "review",
      "done",
    ]);

    await store.apply({ type: "task.create", fields: { title: "Persist me" } }, USER);
    await store.apply({ type: "task.move", taskId: "T-1", columnId: "in-progress" }, USER);
    await store.close();

    const dirStat = await fs.stat(dataDir);
    const fileStat = await fs.stat(file);
    expect(dirStat.mode & 0o777).toBe(0o700);
    expect(fileStat.mode & 0o777).toBe(0o600);

    const store2 = createBoardStore({ file });
    const reloaded = await store2.load();
    expect(reloaded).toEqual(store.snapshot());
    expect(reloaded.tasks).toHaveLength(1);
    expect(reloaded.tasks[0]!.columnId).toBe("in-progress");
    await store2.close();
  });

  it("preserves corrupt JSON and schema-invalid files by copying to .corrupt-<timestamp>", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    // 1) Invalid JSON
    const file1 = path.join(tmpDir, "bad-json.json");
    await fs.writeFile(file1, "{not valid json", "utf8");
    const store1 = createBoardStore({ file: file1, now: () => "2026-04-01T10:20:30.000Z" });
    const loaded1 = await store1.load();
    expect(loaded1.revision).toBe(0);
    expect(loaded1.tasks).toEqual([]);
    expect(errorSpy).toHaveBeenCalledTimes(1);

    const backup1 = `${file1}.corrupt-2026-04-01T10-20-30-000Z`;
    expect(await fs.readFile(backup1, "utf8")).toBe("{not valid json");
    expect(JSON.parse(await fs.readFile(file1, "utf8")).notice).toContain(backup1);
    await store1.close();

    // 2) Valid JSON failing boardSchema
    const file2 = path.join(tmpDir, "bad-schema.json");
    const badSchemaContent = JSON.stringify({ version: 99, columns: [], tasks: [] });
    await fs.writeFile(file2, badSchemaContent, "utf8");
    const store2 = createBoardStore({ file: file2, now: () => "2026-04-01T11:00:00.000Z" });
    const loaded2 = await store2.load();
    expect(loaded2.version).toBe(1);
    expect(loaded2.columns.length).toBe(5);
    expect(errorSpy).toHaveBeenCalledTimes(2);

    const backup2 = `${file2}.corrupt-2026-04-01T11-00-00-000Z`;
    expect(await fs.readFile(backup2, "utf8")).toBe(badSchemaContent);
    await store2.close();
  });

  it("throws on non-ENOENT read errors such as EISDIR", async () => {
    const dirAsFile = path.join(tmpDir, "board.json");
    await fs.mkdir(dirAsFile);
    const store = createBoardStore({ file: dirAsFile });
    await expect(store.load()).rejects.toThrow();
    await store.close();
  });

  it("serializes concurrent applies and isolates BoardError failures", async () => {
    const file = path.join(tmpDir, "board.json");
    const store = createBoardStore({ file });
    await store.load();

    const results = await Promise.allSettled([
      ...Array.from({ length: 10 }, (_, i) =>
        store.apply({ type: "task.create", fields: { title: `Task ${i + 1}` } }, USER),
      ),
      store.apply({ type: "task.move", taskId: "T-999", columnId: "done" }, USER),
      ...Array.from({ length: 10 }, (_, i) =>
        store.apply({ type: "task.create", fields: { title: `Task ${i + 11}` } }, USER),
      ),
    ]);

    expect(results[10]!.status).toBe("rejected");
    if (results[10]!.status === "rejected") {
      expect(results[10]!.reason).toBeInstanceOf(BoardError);
    }
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    expect(fulfilled).toHaveLength(20);
    expect(store.snapshot().tasks).toHaveLength(20);
    expect(store.snapshot().revision).toBe(20);

    // No temp files left behind
    const entries = await fs.readdir(tmpDir);
    expect(entries.sort()).toEqual([
      "board.json",
      "board.json.lock",
      "board.json.revision",
    ]);
    await store.close();
  });

  it("applies batches all-or-nothing with one save and one notification", async () => {
    const file = path.join(tmpDir, "board.json");
    const store = createBoardStore({ file });
    await store.load();

    const events: number[] = [];
    store.subscribe((b) => events.push(b.revision));

    // Successful batch: op 2 moves task created in op 1
    const res = await store.applyMany(
      [
        { type: "task.create", fields: { title: "Batch 1" } },
        { type: "task.move", taskId: "T-1", columnId: "done" },
      ],
      USER,
    );
    expect(res.taskIds).toEqual(["T-1"]);
    expect(res.board.tasks[0]!.columnId).toBe("done");
    expect(events).toEqual([2]);

    // Failing batch: op 1 succeeds in scratch, op 2 fails -> nothing saved or notified
    await expect(
      store.applyMany(
        [
          { type: "task.create", fields: { title: "Should roll back" } },
          { type: "task.move", taskId: "T-999", columnId: "done" },
        ],
        USER,
      ),
    ).rejects.toThrow(BoardError);

    expect(store.snapshot().tasks).toHaveLength(1);
    expect(store.snapshot().revision).toBe(2);
    expect(events).toEqual([2]);

    const onDisk = JSON.parse(await fs.readFile(file, "utf8"));
    expect(onDisk.tasks).toHaveLength(1);
    await store.close();
  });

  it("leaves state unchanged and does not notify listeners when save fails", async () => {
    const file = path.join(tmpDir, "board.json");
    const store = createBoardStore({ file });
    await store.load();
    await store.apply({ type: "task.create", fields: { title: "Initial" } }, USER);

    const before = store.snapshot();
    const notifications: number[] = [];
    store.subscribe((b) => notifications.push(b.revision));

    // Replace target file with a directory so rename fails with EISDIR/ENOTDIR
    await fs.rm(file);
    await fs.mkdir(file);

    await expect(
      store.apply({ type: "task.create", fields: { title: "Will fail save" } }, USER),
    ).rejects.toThrow();

    expect(store.snapshot()).toBe(before);
    expect(store.snapshot().tasks).toHaveLength(1);
    expect(notifications).toEqual([]);
    expect(await fs.readFile(`${file}.revision`, "utf8")).toBe(`${before.id} ${before.revision}\n`);

    // Temp file was cleaned up
    const entries = await fs.readdir(tmpDir);
    expect(entries.sort()).toEqual([
      "board.json",
      "board.json.lock",
      "board.json.revision",
    ]);

    // Recover and ensure later ops still succeed
    await fs.rmdir(file);
    await store.apply({ type: "task.create", fields: { title: "After recovery" } }, USER);
    expect(store.snapshot().tasks).toHaveLength(2);
    expect(notifications).toEqual([2]);
    await store.close();
  });

  it("does not write a board before the store loads it and acquires its lock", async () => {
    const file = path.join(tmpDir, "board.json");
    const store = createBoardStore({ file });
    try {
      await expect(store.apply({ type: "task.create", fields: { title: "Too early" } }, USER))
        .rejects.toThrow("Load the board store");
      await expect(fs.stat(file)).rejects.toMatchObject({ code: "ENOENT" });
      await store.load();
      const result = await store.apply({ type: "task.create", fields: { title: "After load" } }, USER);
      expect(result.taskIds).toEqual(["T-1"]);
    } finally {
      await store.close();
    }
  });

  it("turns each saved board into text once, and gives that text out", async () => {
    const file = path.join(tmpDir, "board.json");
    const store = createBoardStore({ file });
    await store.load();
    const create = (title: string) => store.apply({ type: "task.create", fields: { title } }, USER);

    const stringify = vi.spyOn(JSON, "stringify");
    await create("One");
    expect(`${store.snapshotText()}\n`).toBe(await fs.readFile(file, "utf8"));
    expect(store.snapshotText()).toBe(store.snapshotText());
    expect(stringify.mock.calls.filter(([value]) => value === store.snapshot())).toHaveLength(1);
    stringify.mockRestore();

    // A board that could not be saved is not given out either.
    await fs.rm(file);
    await fs.mkdir(file);
    await expect(create("Will fail save")).rejects.toThrow();
    expect(JSON.parse(store.snapshotText())).toEqual(store.snapshot());
    expect(store.snapshot().tasks).toHaveLength(1);
    await fs.rmdir(file);
    await create("Two");
    await store.close();

    const reloaded = createBoardStore({ file });
    await reloaded.load();
    expect(JSON.parse(reloaded.snapshotText())).toEqual(store.snapshot());
    await reloaded.close();
  });

  it("isolates throwing listeners and waits for queued writes on close()", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const file = path.join(tmpDir, "board.json");
    const store = createBoardStore({ file });
    await store.load();

    const received: number[] = [];
    store.subscribe(() => {
      throw new Error("bad listener");
    });
    const unsub = store.subscribe((b) => received.push(b.revision));

    const p1 = store.apply({ type: "task.create", fields: { title: "One" } }, USER);
    const p2 = store.apply({ type: "task.create", fields: { title: "Two" } }, USER);
    await store.close();
    await Promise.all([p1, p2]);

    expect(received).toEqual([1, 2]);
    expect(errorSpy).toHaveBeenCalledTimes(2);
    unsub();

    // Persisted both before close resolved
    const onDisk = JSON.parse(await fs.readFile(file, "utf8"));
    expect(onDisk.tasks).toHaveLength(2);

    // Post-close apply rejects
    await expect(
      store.apply({ type: "task.create", fields: { title: "Late" } }, USER),
    ).rejects.toThrow(/closed/);
  });
});
