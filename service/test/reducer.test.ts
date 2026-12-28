import { describe, expect, it } from "vitest";
import {
  type Actor,
  type Board,
  columnById,
  columnTasks,
  createDefaultBoard,
  LIMITS,
  openBlockerIds,
  openTaskOrder,
} from "../src/model";
import { type BoardOp, boardOpSchema } from "../src/ops";
import { applyOp, BoardError, type OpContext } from "../src/reducer";
import { summarize } from "../src/summary";

const USER: Actor = { kind: "user", name: "You" };
const AGENT: Actor = { kind: "agent", agentId: "ag-1", provider: "codex", name: "Builder" };

function makeCtx(overrides: Partial<OpContext> = {}): OpContext {
  let seq = 0;
  return {
    actor: USER,
    now: "2026-01-01T12:00:00.000Z",
    newId: () => `id-${++seq}`,
    ...overrides,
  };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function run(board: Board, op: BoardOp, ctx: OpContext = makeCtx()) {
  deepFreeze(board);
  return applyOp(board, op, ctx);
}

describe("shared/ops schema", () => {
  it("validates real calendar due dates and trims text fields", () => {
    const ok = boardOpSchema.safeParse({
      type: "task.create",
      fields: { title: "  Ship it  ", dueDate: "2024-02-29", labels: ["  bug  "] },
    });
    expect(ok.success).toBe(true);
    if (ok.success && ok.data.type === "task.create") {
      expect(ok.data.fields.title).toBe("Ship it");
      expect(ok.data.fields.labels).toEqual(["bug"]);
    }

    expect(
      boardOpSchema.safeParse({
        type: "task.create",
        fields: { title: "Bad leap year", dueDate: "2025-02-29" },
      }).success,
    ).toBe(false);

    expect(
      boardOpSchema.safeParse({
        type: "task.create",
        fields: { title: "   " },
      }).success,
    ).toBe(false);
  });
});

describe("shared/reducer", () => {
  it("creates tasks with defaults, placement, checklist, and done completedAt", () => {
    const ctx = makeCtx({ actor: AGENT });
    let board = createDefaultBoard();

    const r1 = run(
      board,
      {
        type: "task.create",
        fields: { title: "First", labels: ["a", "a", "b"] },
        checklist: ["step 1", "step 2"],
      },
      ctx,
    );
    board = r1.board;
    expect(r1.taskIds).toEqual(["T-1"]);
    expect(board.revision).toBe(1);
    expect(board.nextTaskNumber).toBe(2);
    expect(board.tasks[0]).toMatchObject({
      id: "T-1",
      title: "First",
      columnId: "backlog",
      priority: "none",
      labels: ["a", "b"],
      completedAt: null,
      archivedAt: null,
      createdBy: AGENT,
      checklist: [
        { id: "id-1", text: "step 1", done: false },
        { id: "id-2", text: "step 2", done: false },
      ],
    });

    const r2 = run(
      board,
      { type: "task.create", fields: { title: "Top" }, columnId: "backlog", placement: "top" },
      ctx,
    );
    board = r2.board;
    expect(columnTasks(board, "backlog").map((t) => t.id)).toEqual(["T-2", "T-1"]);

    const r3 = run(
      board,
      {
        type: "task.create",
        fields: { title: "Between" },
        columnId: "backlog",
        placement: { afterId: "T-2" },
      },
      ctx,
    );
    board = r3.board;
    expect(columnTasks(board, "backlog").map((t) => t.id)).toEqual(["T-2", "T-3", "T-1"]);

    const r4 = run(
      board,
      {
        type: "task.create",
        fields: { title: "Before T-1" },
        columnId: "backlog",
        placement: { beforeId: "T-1" },
      },
      ctx,
    );
    board = r4.board;
    expect(columnTasks(board, "backlog").map((t) => t.id)).toEqual(["T-2", "T-3", "T-4", "T-1"]);

    const rDone = run(
      board,
      { type: "task.create", fields: { title: "Already done" }, columnId: "done" },
      ctx,
    );
    expect(rDone.board.tasks.find((t) => t.id === "T-5")?.completedAt).toBe(ctx.now);
  });

  it("refuses invalid task.create ops", () => {
    const board = createDefaultBoard();
    expect(() =>
      run(board, { type: "task.create", fields: { title: "X" }, columnId: "nope" }),
    ).toThrow(BoardError);
    expect(() =>
      run(board, { type: "task.create", fields: { title: "X", blockedBy: ["T-99"] } }),
    ).toThrow(BoardError);
    expect(() =>
      run(board, {
        type: "task.create",
        fields: { title: "X" },
        columnId: "backlog",
        placement: { beforeId: "T-99" },
      }),
    ).toThrow(BoardError);

    const fullBoard: Board = {
      ...board,
      tasks: Array.from({ length: LIMITS.tasks }, (_, i) => ({
        id: `T-${i + 1}`,
        title: `Task ${i}`,
        description: "",
        columnId: "backlog",
        priority: "none",
        labels: [],
        project: null,
        assignee: null,
        dueDate: null,
        blockedBy: [],
        checklist: [],
        comments: [],
        activity: [],
        createdBy: USER,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        completedAt: null,
        completedFrom: null,
        pausedAt: null,
        archivedAt: null,
      })),
    };
    expect(() => run(fullBoard, { type: "task.create", fields: { title: "Overflow" } })).toThrow(
      BoardError,
    );
  });

  it("updates tasks, clears nullable fields, caps activity, and detects blocker cycles", () => {
    let board: Board = {
      ...createDefaultBoard(),
      projects: [{ id: "p1", name: "App", path: null }],
    };
    board = run(board, { type: "task.create", fields: { title: "A" } }).board;
    board = run(board, { type: "task.create", fields: { title: "B" } }).board;
    board = run(board, { type: "task.create", fields: { title: "C" } }).board;

    board = run(board, {
      type: "task.update",
      taskId: "T-1",
      fields: {
        priority: "high",
        assignee: AGENT,
        dueDate: "2026-06-01",
        project: { id: "p1", name: "App" },
        labels: ["x", "x", "y"],
      },
    }).board;
    expect(board.tasks[0]).toMatchObject({
      priority: "high",
      assignee: AGENT,
      dueDate: "2026-06-01",
      project: { id: "p1", name: "App" },
      labels: ["x", "y"],
    });

    // Single-field descriptions and clearing nullable fields
    board = run(board, { type: "task.update", taskId: "T-1", fields: { assignee: null } }).board;
    expect(board.tasks[0]!.assignee).toBeNull();
    expect(board.tasks[0]!.activity.at(-1)?.text).toBe("removed the assignee");

    board = run(board, { type: "task.update", taskId: "T-1", fields: { dueDate: null } }).board;
    expect(board.tasks[0]!.dueDate).toBeNull();
    expect(board.tasks[0]!.activity.at(-1)?.text).toBe("removed the due date");

    // Refusals: missing task, empty fields, self-blocker
    expect(() =>
      run(board, { type: "task.update", taskId: "T-99", fields: { title: "Nope" } }),
    ).toThrow(BoardError);
    expect(() => run(board, { type: "task.update", taskId: "T-1", fields: {} })).toThrow(
      BoardError,
    );
    expect(() =>
      run(board, { type: "task.update", taskId: "T-1", fields: { blockedBy: ["T-1"] } }),
    ).toThrow(BoardError);

    // Blockers: T-1 blocked by T-2, T-2 blocked by T-3 -> T-3 blocked by T-1 is a 3-cycle!
    board = run(board, { type: "task.update", taskId: "T-1", fields: { blockedBy: ["T-2"] } }).board;
    board = run(board, { type: "task.update", taskId: "T-2", fields: { blockedBy: ["T-3"] } }).board;
    expect(openBlockerIds(openTaskOrder(board), board.tasks[0]!)).toEqual(["T-2"]);
    expect(() =>
      run(board, { type: "task.update", taskId: "T-3", fields: { blockedBy: ["T-1"] } }),
    ).toThrow(/block each other/);

    // Direct 2-cycle
    expect(() =>
      run(board, { type: "task.update", taskId: "T-2", fields: { blockedBy: ["T-1"] } }),
    ).toThrow(/block each other/);

    // Activity cap
    for (let i = 0; i < LIMITS.activity + 10; i += 1) {
      board = run(board, {
        type: "task.update",
        taskId: "T-1",
        fields: { priority: i % 2 === 0 ? "low" : "medium" },
      }).board;
    }
    expect(board.tasks[0]!.activity.length).toBe(LIMITS.activity);
  });

  it("moves tasks, updates completedAt across done transitions, and handles placement/refusals", () => {
    let board = createDefaultBoard();
    board = run(board, {
      type: "column.create",
      name: "Shipped",
      done: true,
    }).board;
    board = run(board, { type: "task.create", fields: { title: "One" }, columnId: "todo" }).board;
    board = run(board, { type: "task.create", fields: { title: "Two" }, columnId: "todo" }).board;
    board = run(board, { type: "task.create", fields: { title: "Three" }, columnId: "todo" }).board;

    // Reordering is recorded too
    const prevActivityLen = board.tasks[2]!.activity.length;
    board = run(board, {
      type: "task.move",
      taskId: "T-3",
      columnId: "todo",
      placement: { beforeId: "T-1" },
    }).board;
    expect(columnTasks(board, "todo").map((t) => t.id)).toEqual(["T-3", "T-1", "T-2"]);
    expect(board.tasks.find((t) => t.id === "T-3")!.activity.length).toBe(prevActivityLen + 1);

    // Move to done column sets completedAt and logs activity
    const tDone = "2026-02-01T10:00:00.000Z";
    board = run(
      board,
      { type: "task.move", taskId: "T-1", columnId: "done" },
      makeCtx({ now: tDone }),
    ).board;
    expect(board.tasks.find((t) => t.id === "T-1")!.completedAt).toBe(tDone);
    expect(board.tasks.find((t) => t.id === "T-1")!.activity.at(-1)?.text).toBe("moved to Done");

    // Moving between two done columns preserves original completedAt
    board = run(
      board,
      { type: "task.move", taskId: "T-1", columnId: board.columns.at(-1)!.id },
      makeCtx({ now: "2026-02-02T10:00:00.000Z" }),
    ).board;
    expect(board.tasks.find((t) => t.id === "T-1")!.completedAt).toBe(tDone);

    // Moving out of done clears completedAt
    board = run(board, {
      type: "task.move",
      taskId: "T-1",
      columnId: "in-progress",
    }).board;
    expect(board.tasks.find((t) => t.id === "T-1")!.completedAt).toBeNull();

    // Moving archived task is refused
    board = run(board, { type: "task.archive", taskIds: ["T-2"] }).board;
    expect(() =>
      run(board, { type: "task.move", taskId: "T-2", columnId: "done" }),
    ).toThrow(/archived/);

    // Anchor archived or in another column is refused
    expect(() =>
      run(board, {
        type: "task.move",
        taskId: "T-1",
        columnId: "todo",
        placement: { beforeId: "T-2" },
      }),
    ).toThrow(BoardError);
  });

  it("archives, restores, and deletes tasks (cleaning up blockedBy references)", () => {
    let board = createDefaultBoard();
    board = run(board, { type: "task.create", fields: { title: "Blocker" } }).board;
    board = run(board, {
      type: "task.create",
      fields: { title: "Blocked", blockedBy: ["T-1"] },
    }).board;

    // Archiving removes the blocker from the open blocker list.
    board = run(board, { type: "task.archive", taskIds: ["T-1", "T-1"] }).board;
    expect(board.tasks[0]!.archivedAt).not.toBeNull();
    expect(openBlockerIds(openTaskOrder(board), board.tasks[1]!)).toEqual([]);

    // Idempotent archive does not add extra activity
    const actCount = board.tasks[0]!.activity.length;
    board = run(board, { type: "task.archive", taskIds: ["T-1"] }).board;
    expect(board.tasks[0]!.activity.length).toBe(actCount);

    // Restore
    board = run(board, { type: "task.restore", taskIds: ["T-1"] }).board;
    expect(board.tasks[0]!.archivedAt).toBeNull();
    expect(openBlockerIds(openTaskOrder(board), board.tasks[1]!)).toEqual(["T-1"]);

    // Delete cleans blockedBy on other tasks
    board = run(board, { type: "task.delete", taskIds: ["T-1"] }).board;
    expect(board.tasks.map((t) => t.id)).toEqual(["T-2"]);
    expect(board.tasks[0]!.blockedBy).toEqual([]);

    expect(() => run(board, { type: "task.delete", taskIds: ["T-99"] })).toThrow(BoardError);
  });

  it("handles comments and checklist ops including limits and refusals", () => {
    const ctx = makeCtx();
    let board = createDefaultBoard();
    board = run(board, { type: "task.create", fields: { title: "Work" } }, ctx).board;

    board = run(board, { type: "comment.add", taskId: "T-1", body: "Hello" }, ctx).board;
    const commentId = board.tasks[0]!.comments[0]!.id;
    expect(board.tasks[0]!.comments).toHaveLength(1);

    expect(() =>
      run(board, { type: "comment.delete", taskId: "T-1", commentId: "missing" }, ctx),
    ).toThrow(BoardError);

    board = run(board, { type: "comment.delete", taskId: "T-1", commentId }, ctx).board;
    expect(board.tasks[0]!.comments).toHaveLength(0);

    board = run(board, { type: "checklist.add", taskId: "T-1", text: "Write tests" }, ctx).board;
    const itemId = board.tasks[0]!.checklist[0]!.id;
    board = run(
      board,
      { type: "checklist.update", taskId: "T-1", itemId, text: "Write thorough tests", done: true },
      ctx,
    ).board;
    expect(board.tasks[0]!.checklist[0]).toEqual({
      id: itemId,
      text: "Write thorough tests",
      done: true,
    });

    expect(() =>
      run(board, { type: "checklist.update", taskId: "T-1", itemId: "nope", done: false }, ctx),
    ).toThrow(BoardError);
    expect(() =>
      run(board, { type: "checklist.remove", taskId: "T-1", itemId: "nope" }, ctx),
    ).toThrow(BoardError);

    board = run(board, { type: "checklist.remove", taskId: "T-1", itemId }, ctx).board;
    expect(board.tasks[0]!.checklist).toHaveLength(0);
  });

  it("handles column create, update (with done transition), move, and delete", () => {
    let board = createDefaultBoard();
    const c1 = run(board, { type: "column.create", name: "QA", index: 3, wipLimit: 3 });
    board = c1.board;
    const qa = c1.columnId!;
    expect(qa).toBe("qa");
    expect(board.columns[3]).toMatchObject({
      id: qa,
      name: "QA",
      tone: "muted",
      done: false,
      wipLimit: 3,
    });

    // The same name gets its own ID
    const c2 = run(board, { type: "column.create", name: "QA", done: true });
    board = c2.board;
    expect(c2.columnId).not.toBe(qa);
    expect(board.columns.at(-1)?.tone).toBe("success");

    // Put a task in QA, then mark QA as done -> completedAt set; then unmark -> cleared
    board = run(board, { type: "task.create", fields: { title: "Test" }, columnId: qa }).board;
    const nowDone = "2026-03-01T00:00:00.000Z";
    board = run(
      board,
      { type: "column.update", columnId: qa, done: true, wipLimit: null },
      makeCtx({ now: nowDone }),
    ).board;
    expect(board.columns.find((c) => c.id === qa)?.wipLimit).toBeNull();
    expect(board.tasks[0]!.completedAt).toBe(nowDone);

    board = run(board, { type: "column.update", columnId: qa, done: false }).board;
    expect(board.tasks[0]!.completedAt).toBeNull();

    // Move column
    board = run(board, { type: "column.move", columnId: qa, index: 0 }).board;
    expect(board.columns[0]!.id).toBe(qa);

    // Delete column with task requires moveTasksTo
    expect(() => run(board, { type: "column.delete", columnId: qa })).toThrow(/moveTasksTo/);
    expect(() =>
      run(board, { type: "column.delete", columnId: qa, moveTasksTo: qa }),
    ).toThrow(/different column/);

    // Archive task in QA and verify column.delete still refuses without moveTasksTo
    board = run(board, { type: "task.archive", taskIds: ["T-1"] }).board;
    expect(() => run(board, { type: "column.delete", columnId: qa })).toThrow(/moveTasksTo/);

    // Delete with moveTasksTo="done" moves task and sets completedAt
    const del = run(board, { type: "column.delete", columnId: qa, moveTasksTo: "done" });
    board = del.board;
    expect(del.taskIds).toEqual(["T-1"]);
    expect(board.columns.some((c) => c.id === qa)).toBe(false);
    expect(board.tasks[0]!.columnId).toBe("done");
    expect(board.tasks[0]!.completedAt).not.toBeNull();

    // Delete down to 1 column, then refuse deleting the last column
    while (board.columns.length > 1) {
      const col = board.columns.find((c) => c.id !== "done")!;
      board = run(board, { type: "column.delete", columnId: col.id }).board;
    }
    expect(() => run(board, { type: "column.delete", columnId: "done" })).toThrow(
      /at least one column/,
    );
  });
});

describe("values changed in the app", () => {
  it("remembers where a task was completed from, through renames and deletions", () => {
    const from = (current: Board) => columnById(current, current.tasks[0]!.completedFrom);
    let board = createDefaultBoard();
    ({ board } = run(board, { type: "task.create", fields: { title: "A" }, columnId: "review" }));
    ({ board } = run(board, { type: "task.move", taskId: "T-1", columnId: "done" }));
    expect(from(board)?.id).toBe("review");

    ({ board } = run(board, { type: "column.update", columnId: "review", name: "Checking" }));
    expect(from(board)?.name).toBe("Checking");

    const { board: deleted } = run(board, { type: "column.delete", columnId: "checking" });
    expect(from(deleted)).toBeUndefined();

    ({ board } = run(board, { type: "task.move", taskId: "T-1", columnId: "todo" }));
    expect(board.tasks[0]!.completedFrom).toBeNull();
  });

  it("keeps the names of tasks' projects as they are in the board's list", () => {
    let { board, projectId } = run(createDefaultBoard(), { type: "project.create", name: "Old" });
    const project = { id: projectId!, name: "Made up" };
    ({ board } = run(board, { type: "task.create", fields: { title: "A", project } }));
    expect(board.tasks[0]!.project!.name).toBe("Old");
    const renamed = run(board, { type: "project.update", projectId: project.id, name: "New" });
    board = renamed.board;
    expect(renamed.taskIds).toEqual(["T-1"]);
    expect(board.tasks[0]!.project).toEqual({ id: project.id, name: "New" });
    expect(() => run(board, { type: "project.create", name: "new" })).toThrow(/already/);
    const elsewhere = { title: "B", project: { id: "gone", name: "Gone" } };
    expect(() => run(board, { type: "task.create", fields: elsewhere })).toThrow(/does not exist/);
    const deleted = run(board, { type: "project.delete", projectId: project.id });
    expect(deleted.taskIds).toEqual(["T-1"]);
    expect(deleted.board).toMatchObject({ projects: [], tasks: [{ project: null }] });
  });

  it("stores absolute project paths and rejects lexical equivalents", () => {
    const op = boardOpSchema.parse({ type: "project.create", name: "One", path: "/work/a/../b/" });
    const { board } = run(createDefaultBoard(), op);
    expect(board.projects[0]?.path).toBe("/work/b");
    expect(() => run(board, { type: "project.create", name: "Two", path: "/work/./b" }))
      .toThrow(/already uses the folder/);
  });

  it("ignores relative legacy folders and rejects NUL in a new path", () => {
    const board = {
      ...createDefaultBoard(),
      projects: [{ id: "legacy", name: "Legacy", path: "." }],
    };
    expect(run(board, { type: "project.create", name: "Current", path: process.cwd() }).board.projects)
      .toHaveLength(2);
    expect(boardOpSchema.safeParse({ type: "project.create", name: "Bad", path: "/bad\0path" }).success)
      .toBe(false);
  });
});

describe("priorities", () => {
  const withTask = (priority: string) =>
    run(createDefaultBoard(), { type: "task.create", fields: { title: "A", priority } }).board;

  it("gives a renamed priority a new ID and takes its tasks along", () => {
    const renamed = run(withTask("urgent"), {
      type: "priority.update",
      priorityId: "urgent",
      name: "Drop everything",
      tone: "purple",
    });
    let { board } = renamed;
    expect(renamed.taskIds).toEqual(["T-1"]);
    expect(board.priorities[0]).toEqual({
      id: "drop-everything",
      formerIds: ["urgent"],
      name: "Drop everything",
      tone: "purple",
    });
    expect(board.tasks[0]!.priority).toBe("drop-everything");
    ({ board } = run(board, { type: "task.create", fields: { title: "B", priority: "urgent" } }));
    expect(board.tasks[1]!.priority).toBe("drop-everything");
    ({ board } = run(board, { type: "task.update", taskId: "T-2", fields: { priority: "low" } }));
    expect(board.tasks[1]!.activity.at(-1)!.text).toBe("set priority to Low");
  });

  it("creates, orders and deletes, and never reuses an ID", () => {
    let { board } = run(withTask("low"), { type: "priority.create", name: "Someday", index: 1 });
    expect(board.priorities.map(({ id }) => id)).toEqual(["urgent", "someday", "high", "medium", "low"]);
    ({ board } = run(board, { type: "priority.move", priorityId: "someday", index: 4 }));
    expect(board.priorities.at(-1)!.id).toBe("someday");

    expect(() => run(board, { type: "priority.delete", priorityId: "low" })).toThrow(/moveTasksTo/);
    expect(() =>
      run(board, { type: "priority.delete", priorityId: "low", moveTasksTo: "low" }),
    ).toThrow(BoardError);
    ({ board } = run(board, { type: "priority.delete", priorityId: "low", moveTasksTo: "none" }));
    expect(board.tasks[0]!.priority).toBe("none");
    expect(() =>
      run(board, { type: "task.update", taskId: "T-1", fields: { priority: "low" } }),
    ).toThrow(/does not exist/);

    ({ board } = run(board, { type: "priority.create", name: "Low" }));
    ({ board } = run(board, { type: "priority.create", name: "None" }));
    const [low, none] = board.priorities.slice(-2);
    expect(low!.id).toMatch(/^low-/);
    expect(none!.id).toMatch(/^none-/);
  });

  it("can hold none at all", () => {
    let board = createDefaultBoard();
    for (const { id } of board.priorities) {
      ({ board } = run(board, { type: "priority.delete", priorityId: id }));
    }
    ({ board } = run(board, { type: "task.create", fields: { title: "A" } }));
    expect(board.tasks[0]!.priority).toBe("none");
  });
});

describe("paused tasks", () => {
  it("pauses and resumes idempotently, logs activity, and keeps paused blockers active", () => {
    const tPause = "2026-04-01T10:00:00.000Z";
    const tResume = "2026-04-02T10:00:00.000Z";
    let board = createDefaultBoard();
    board = run(board, { type: "task.create", fields: { title: "Blocker" }, columnId: "todo" }).board;
    board = run(board, {
      type: "task.create",
      fields: { title: "Dependent", blockedBy: ["T-1"] },
      columnId: "todo",
    }).board;

    const paused = run(board, { type: "task.pause", taskIds: ["T-1", "T-1"] }, makeCtx({ now: tPause }));
    board = paused.board;
    expect(paused.taskIds).toEqual(["T-1"]);
    expect(board.tasks[0]!.pausedAt).toBe(tPause);
    expect(board.tasks[0]!.activity.at(-1)?.text).toBe("paused");
    // Paused blockers still block dependents.
    expect(openBlockerIds(openTaskOrder(board), board.tasks[1]!)).toEqual(["T-1"]);

    // Idempotent pause leaves activity and taskIds empty.
    const actCount = board.tasks[0]!.activity.length;
    const pausedAgain = run(board, { type: "task.pause", taskIds: ["T-1"] });
    expect(pausedAgain.taskIds).toEqual([]);
    expect(pausedAgain.board.tasks[0]!.activity.length).toBe(actCount);

    const resumed = run(board, { type: "task.resume", taskIds: ["T-1"] }, makeCtx({ now: tResume }));
    board = resumed.board;
    expect(resumed.taskIds).toEqual(["T-1"]);
    expect(board.tasks[0]!.pausedAt).toBeNull();
    expect(board.tasks[0]!.activity.at(-1)?.text).toBe("resumed");

    const resumedAgain = run(board, { type: "task.resume", taskIds: ["T-1"] });
    expect(resumedAgain.taskIds).toEqual([]);
  });

  it("refuses pausing archived, completed, or missing tasks", () => {
    let board = createDefaultBoard();
    board = run(board, { type: "task.create", fields: { title: "Archived" }, columnId: "todo" }).board;
    board = run(board, { type: "task.create", fields: { title: "Done" }, columnId: "done" }).board;
    board = run(board, { type: "task.archive", taskIds: ["T-1"] }).board;

    expect(() => run(board, { type: "task.pause", taskIds: ["T-1"] })).toThrow(/archived/);
    expect(() => run(board, { type: "task.pause", taskIds: ["T-2"] })).toThrow(/completed/);
    expect(() => run(board, { type: "task.pause", taskIds: ["T-99"] })).toThrow(/does not exist/);
    expect(() => run(board, { type: "task.resume", taskIds: ["T-99"] })).toThrow(/does not exist/);
  });

  it("clears pausedAt when moving to done, marking a column done, or archiving", () => {
    let board = createDefaultBoard();
    board = run(board, { type: "task.create", fields: { title: "Move done" }, columnId: "todo" }).board;
    board = run(board, { type: "task.create", fields: { title: "Col done" }, columnId: "review" }).board;
    board = run(board, { type: "task.create", fields: { title: "Archive me" }, columnId: "todo" }).board;
    board = run(board, { type: "task.pause", taskIds: ["T-1", "T-2", "T-3"] }).board;

    board = run(board, { type: "task.move", taskId: "T-1", columnId: "done" }).board;
    expect(board.tasks.find((t) => t.id === "T-1")!.pausedAt).toBeNull();
    expect(board.tasks.find((t) => t.id === "T-1")!.completedAt).not.toBeNull();

    const colDone = run(board, { type: "column.update", columnId: "review", done: true });
    board = colDone.board;
    expect(colDone.taskIds).toContain("T-2");
    expect(board.tasks.find((t) => t.id === "T-2")!.pausedAt).toBeNull();
    expect(board.tasks.find((t) => t.id === "T-2")!.completedAt).not.toBeNull();

    board = run(board, { type: "task.archive", taskIds: ["T-3"] }).board;
    expect(board.tasks.find((t) => t.id === "T-3")!.pausedAt).toBeNull();
    expect(board.tasks.find((t) => t.id === "T-3")!.archivedAt).not.toBeNull();
  });

  it("excludes paused tasks from summary counts", () => {
    let board = createDefaultBoard();
    board = run(board, {
      type: "task.create",
      fields: { title: "Active overdue", dueDate: "2026-04-01" },
      columnId: "todo",
    }).board;
    board = run(board, {
      type: "task.create",
      fields: { title: "Paused overdue", dueDate: "2026-04-01" },
      columnId: "todo",
    }).board;
    board = run(board, {
      type: "task.create",
      fields: { title: "Paused today", dueDate: "2026-04-10" },
      columnId: "in-progress",
    }).board;
    board = run(board, { type: "task.pause", taskIds: ["T-2", "T-3"] }).board;

    const summary = summarize(board, "2026-04-10");
    expect(summary.open).toBe(1);
    expect(summary.overdue).toBe(1);
    expect(summary.dueToday).toBe(0);
    expect(summary.columns.find((c) => c.id === "todo")?.count).toBe(1);
    expect(summary.columns.find((c) => c.id === "in-progress")?.count).toBe(0);
  });
});
