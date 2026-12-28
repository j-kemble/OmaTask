import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  type Actor,
  appliedSchema,
  type Board,
  boardSchema,
  createDefaultBoard,
  LIMITS,
  NO_PRIORITY,
  priorityById,
} from "./model";
import { acquireLock, type Lock } from "./lock";
import { type BoardOpInput, boardOpSchema, isCalendarDate } from "./ops";
import { namesOtherTask, type Origin, type Session, wasRolledBack } from "./session";
import { applyOp, BoardError, matchColumnId, type OpContext, type OpResult } from "./reducer";
import { DIR_MODE, FILE_MODE } from "./paths";

/** What one saved change touched, and who made it. */
export interface BoardChange {
  taskIds: string[];
  noteIds: string[];
  actor: Actor;
}
export type BoardListener = (board: Board, change: BoardChange) => void;

export interface FirstBoard {
  board: Board;
  /** Called once the board is on disk, so that a crash before then leaves everything to do again. */
  saved(board: Board, error?: string): Promise<void>;
}

export interface BoardStoreOptions {
  file: string;
  /** Gives the first board when there is no file yet. Null for the default one. */
  firstBoard?: () => Promise<FirstBoard | null>;
  now?: () => string;
  newId?: () => string;
}

/** Ops, or a function that derives them from the board once earlier writes are done. */
export type OpsSource = readonly BoardOpInput[] | ((board: Board) => readonly BoardOpInput[]);

export interface ApplyOptions {
  /** An op still queued when this aborts is dropped. */
  signal?: AbortSignal;
  /** Names a client's change. Repeating one the board already contains does nothing. */
  origin?: Origin;
}

interface SavedOpResult extends OpResult {
  revision: number;
}

export interface BoardStore {
  load(): Promise<Board>;
  snapshot(): Board;
  /** `snapshot()` as JSON. The text that was saved, so that a change is turned into text once. */
  snapshotText(): string;
  session(): Session;
  apply(op: BoardOpInput, actor: Actor, options?: ApplyOptions): Promise<SavedOpResult>;
  applyMany(source: OpsSource, actor: Actor, options?: ApplyOptions): Promise<SavedOpResult>;
  subscribe(listener: BoardListener): () => void;
  close(): Promise<void>;
}

function isErrnoException(err: unknown): err is NodeJS.ErrnoException {
  return typeof err === "object" && err !== null && "code" in err;
}

function parseOp(rawOp: BoardOpInput) {
  const parsed = boardOpSchema.safeParse(rawOp);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = issue?.path.length ? `${issue.path.join(".")}: ` : "";
  throw new BoardError(issue ? `${where}${issue.message}` : "Invalid board operation");
}

function formatCorruptTimestamp(iso: string): string {
  return iso.replace(/[:.]/g, "-");
}

const REMEMBERED_MUTATIONS = 200;

/**
 * Unreadable mutation receipts must not cost the user the board. Without them no earlier mutation
 * can be shown to be absent, so all count as forgotten.
 */
function withUsableReceipts(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null || !("applied" in raw)) return raw;
  if (appliedSchema.safeParse(raw.applied).success) return raw;
  return { ...raw, applied: [], forgotten: "revision" in raw ? raw.revision : 0 };
}

/** Lists every project that tasks name, so that a board from the plugin, which had no list, works. */
function withTaskProjects(board: Board): Board {
  const known = new Map(board.projects.map((project) => [project.id, project]));
  for (const { project } of board.tasks) {
    if (project && !known.has(project.id)) known.set(project.id, { ...project, path: null });
  }
  if (known.size === board.projects.length) return board;
  return { ...board, projects: [...known.values()] };
}

/** Fixes what has one right answer. Returns a reason when the board contradicts itself. */
export function repair(board: Board): { board: Board } | { reason: string } {
  const taskIds = new Set(board.tasks.map((task) => task.id));
  const columnIds = new Set(board.columns.map((column) => column.id));
  if (taskIds.size < board.tasks.length) return { reason: "duplicate task IDs" };
  if (columnIds.size < board.columns.length) return { reason: "duplicate column IDs" };
  const noteIds = new Set(board.notes.map((note) => note.id));
  if (noteIds.size < board.notes.length) return { reason: "duplicate note IDs" };
  const priorityIds = new Set(board.priorities.map((priority) => priority.id));
  if (priorityIds.size < board.priorities.length) return { reason: "duplicate priority IDs" };
  if (board.tasks.some((task) => !columnIds.has(task.columnId))) {
    return { reason: "a task is in a column that does not exist" };
  }
  const numbers = board.tasks.map((task) => Number(/^T-(\d+)$/.exec(task.id)?.[1] ?? 0));
  const highest = numbers.reduce((max, number) => Math.max(max, number), 0);
  const highestNote = board.notes.reduce(
    (max, note) => Math.max(max, Number(/^N-(\d+)$/.exec(note.id)?.[1] ?? 0)),
    0,
  );
  return {
    board: withTaskProjects({
      ...board,
      nextNoteNumber: Math.max(board.nextNoteNumber, highestNote + 1),
      nextTaskNumber: Math.max(board.nextTaskNumber, highest + 1),
      tasks: board.tasks.map((task) => ({
        ...task,
        blockedBy: task.blockedBy.filter((id) => taskIds.has(id)),
        priority: priorityById(board, task.priority)?.id ?? NO_PRIORITY,
      })),
    }),
  };
}

/** Removes due dates that the calendar cannot show. Returns the tasks as `T-1 (0099-02-01)`. */
function dropBadDates(board: Board): { board: Board; dropped: string[] } {
  const dropped: string[] = [];
  const tasks = board.tasks.map((task) => {
    if (task.dueDate === null || isCalendarDate(task.dueDate)) return task;
    dropped.push(`${task.id} (${task.dueDate})`);
    return { ...task, dueDate: null };
  });
  return { board: { ...board, tasks }, dropped };
}

/** The size of a board's file, which ends with a newline. */
function fileBytes(json: string): number {
  return Buffer.byteLength(json) + 1;
}

const KEPT_COMMENTS = 10;
const KEPT_DESCRIPTION = 1000;

/** Steps that make a board smaller, mildest first. Each builds on the one before. */
const REDUCTIONS: readonly { removed: string; apply(board: Board): Board }[] = [
  {
    removed: "archived tasks",
    apply: (board) => ({ ...board, tasks: board.tasks.filter((task) => !task.archivedAt) }),
  },
  {
    removed: `all but the last ${KEPT_COMMENTS} comments of each task`,
    apply: (board) => ({
      ...board,
      tasks: board.tasks.map((task) => ({
        ...task,
        comments: task.comments.slice(-KEPT_COMMENTS),
      })),
    }),
  },
  {
    removed: `all comments, and descriptions after ${KEPT_DESCRIPTION} characters`,
    apply: (board) => ({
      ...board,
      tasks: board.tasks.map((task) => ({
        ...task,
        comments: [],
        description: task.description.slice(0, KEPT_DESCRIPTION),
      })),
    }),
  },
];

/** A board that apps can receive, or null when no reduction is enough. */
function reduce(board: Board): { board: Board; removed: string[] } | null {
  let current = board;
  const removed: string[] = [];
  for (const step of REDUCTIONS) {
    current = step.apply(current);
    removed.push(step.removed);
    if (fileBytes(JSON.stringify(current)) <= LIMITS.boardBytes) {
      return { board: current, removed };
    }
  }
  return null;
}

async function writeAtomic(file: string, json: string): Promise<void> {
  const dir = path.dirname(file);
  const created = await fs.mkdir(dir, { recursive: true, mode: DIR_MODE });
  if (created !== undefined) {
    await fs.chmod(dir, DIR_MODE);
  }
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    const handle = await fs.open(tmp, "wx", FILE_MODE);
    try {
      await handle.writeFile(json, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.chmod(tmp, FILE_MODE);
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.unlink(tmp).catch(() => {});
    throw err;
  }
}

export function createBoardStore(options: BoardStoreOptions): BoardStore {
  const { file } = options;
  const revisionFile = `${file}.revision`;
  const getNow = options.now ?? (() => new Date().toISOString());
  const getNewId = options.newId ?? (() => randomUUID());

  let board: Board = createDefaultBoard();
  /** `board` as JSON. Null until there is a saved or loaded one. */
  let boardJson: string | null = null;
  let queue: Promise<void> = Promise.resolve();
  let closed = false;
  let lock: Lock | null = null;
  let savedBytes = 0;
  let session: Session = { id: "", loadedRevision: 0 };
  const listeners = new Set<BoardListener>();

  function notify(next: Board, change: BoardChange): void {
    for (const listener of [...listeners]) {
      try {
        listener(next, change);
      } catch (err) {
        console.error("[omatask] board listener threw:", err);
      }
    }
  }

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = queue.then(task);
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /** Makes `next` the current board. `json` is its text. */
  function adopt(next: Board, json: string, bytes = fileBytes(json)): void {
    board = next;
    boardJson = json;
    savedBytes = bytes;
  }

  /**
   * Notes the revision beside the board before writing it. A board file that is older, or another
   * board, is a restored copy, in which task IDs given out since can name other tasks.
   */
  async function write(next: Board, json: string, bytes?: number): Promise<void> {
    await fs.mkdir(path.dirname(file), { recursive: true, mode: DIR_MODE });
    await fs.writeFile(revisionFile, `${next.id} ${next.revision}\n`, { mode: FILE_MODE });
    try {
      await writeAtomic(file, `${json}\n`);
    } catch (error) {
      if (boardJson !== null) {
        // The previous board is still committed. Keep its identity on the next start.
        await fs.writeFile(revisionFile, `${board.id} ${board.revision}\n`, { mode: FILE_MODE })
          .catch((err) => console.error("[omatask] Could not restore board revision:", err));
      }
      throw error;
    }
    adopt(next, json, bytes);
  }

  async function isRestoredCopy(loaded: Board): Promise<boolean> {
    const note = await fs.readFile(revisionFile, "utf8").catch(() => "");
    if (!note) return false;
    const [id, revision] = note.trim().split(" ");
    return id !== loaded.id || loaded.revision < Number(revision);
  }

  async function save(next: Board): Promise<Board> {
    await write(next, JSON.stringify(next));
    return board;
  }

  /** Adopts a loaded board, changing what apps could not receive or show. */
  async function makeUsable(loaded: Board, raw: string): Promise<Board | null> {
    // A new ID keeps changes meant for the newer board off this one.
    const id = loaded.id && !(await isRestoredCopy(loaded)) ? loaded.id : randomUUID();
    let next = { ...loaded, id };
    const json = JSON.stringify(next);
    const notices: string[] = [];
    if (fileBytes(json) > LIMITS.boardBytes) {
      const reduced = reduce(next);
      if (!reduced) return null;
      const backup = `${file}.full-${formatCorruptTimestamp(getNow())}`;
      await writeAtomic(backup, raw);
      const fixed = repair(reduced.board);
      if ("reason" in fixed) return null;
      next = fixed.board;
      notices.push(
        `The board was too large to open, so these were removed: ${reduced.removed.join("; ")}. The full board is at ${backup}`,
      );
    }
    const dates = dropBadDates(next);
    if (dates.dropped.length > 0) {
      next = dates.board;
      const shown = dates.dropped.slice(0, 5).join(", ");
      const more = dates.dropped.length > 5 ? `, and ${dates.dropped.length - 5} more` : "";
      notices.push(`Removed due dates that are not real dates from 1970 on: ${shown}${more}`);
    }
    // Columns renamed by a version that kept their IDs.
    const { columns } = next;
    for (const column of columns) next = matchColumnId(next, column.id, getNewId);
    if (notices.length === 0 && id === loaded.id && next.columns === columns) {
      // Nothing above replaced `next`, so `json` is still its text.
      adopt(next, json);
      return board;
    }
    for (const notice of notices) console.warn(`[omatask] ${notice}`);
    const earlier = next.notice ? [next.notice] : [];
    return save({
      ...next,
      notice: [...earlier, ...notices].join("\n") || null,
    });
  }

  async function loadFromDisk(): Promise<Board> {
    lock ??= await acquireLock(file);
    let raw: string;
    try {
      raw = await fs.readFile(file, "utf8");
    } catch (err) {
      if (isErrnoException(err) && err.code === "ENOENT") {
        const first = (await options.firstBoard?.()) ?? null;
        // Without an ID it gets a new one, so that nothing meant for its source reaches it.
        const usable =
          first && (await makeUsable({ ...first.board, id: "" }, `${JSON.stringify(first.board)}\n`));
        const error = first && !usable ? "The source board is too large to import." : undefined;
        const saved = usable ?? (await save({
          ...createDefaultBoard(),
          id: randomUUID(),
          notice: error ?? null,
        }));
        await first?.saved(saved, error);
        return saved;
      }
      throw err;
    }

    let parsedJson: unknown;
    let corruptReason: string | null = null;
    try {
      parsedJson = JSON.parse(raw);
    } catch (err) {
      corruptReason = err instanceof Error ? err.message : String(err);
    }

    if (corruptReason === null) {
      const checked = boardSchema.safeParse(withUsableReceipts(parsedJson));
      if (checked.success) {
        const repaired = repair(checked.data);
        if ("board" in repaired) {
          const usable = await makeUsable(repaired.board, raw);
          if (usable) return usable;
          corruptReason = "too large";
        } else corruptReason = repaired.reason;
      } else {
        corruptReason = checked.error.issues
          .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
          .join("; ");
      }
    }

    const backup = `${file}.corrupt-${formatCorruptTimestamp(getNow())}`;
    await fs.copyFile(file, backup);
    await fs.chmod(backup, FILE_MODE);
    console.error(
      `[omatask] Corrupt board file at ${file} (${corruptReason}). Copied to ${backup} and started with a default board.`,
    );
    return save({
      ...createDefaultBoard(),
      id: randomUUID(),
      notice: `The saved board could not be used, so this is a new one. The old file is at ${backup}`,
    });
  }

  function load(): Promise<Board> {
    if (closed) return Promise.reject(new Error("Board store is closed"));
    return enqueue(async () => {
      const loaded = await loadFromDisk();
      session = { id: randomUUID(), loadedRevision: loaded.revision };
      return loaded;
    });
  }

  function snapshot(): Board {
    return board;
  }

  function snapshotText(): string {
    boardJson ??= JSON.stringify(board);
    return boardJson;
  }

  function applyMany(
    source: OpsSource,
    actor: Actor,
    { signal, origin }: ApplyOptions = {},
  ): Promise<SavedOpResult> {
    if (closed) return Promise.reject(new Error("Board store is closed"));
    return enqueue(async () => {
      if (signal?.aborted) throw new Error("The call was canceled");
      if (!session.id) throw new Error("Load the board store before applying changes");
      if (origin) {
        const { boardId, sessionId, since, targets } = origin;
        if (
          boardId !== board.id ||
          wasRolledBack(sessionId, since, session) ||
          (Object.keys(targets).length > 0 &&
            (namesOtherTask(targets, board.tasks) || namesOtherTask(targets, board.notes)))
        ) {
          throw new BoardError("This board has been replaced. Check it before you try again.");
        }
        const receipt = board.applied.find(({ id }) => id === origin.mutationId);
        if (receipt) {
          const { id, taskIds = [], ...result } = receipt;
          return { board, taskIds, ...result };
        }
        if (since < board.forgotten) {
          throw new BoardError(
            "Too much has changed to tell whether this was saved. Check the board, and add it again if it is missing.",
          );
        }
      }
      const ops = typeof source === "function" ? source(board) : source;
      if (ops.length === 0) return { board, revision: board.revision, taskIds: [] };
      const ctx: OpContext = { actor, now: getNow(), newId: getNewId };
      let current = board;
      const changedTasks = new Set<string>();
      let columnId: string | undefined;
      let noteId: string | undefined;
      let projectId: string | undefined;
      const changedNotes = new Set<string>();

      for (const rawOp of ops) {
        const op = parseOp(rawOp);
        const result = applyOp(current, op, ctx);
        current = result.board;
        for (const id of result.taskIds) changedTasks.add(id);
        columnId = result.columnId ?? columnId;
        noteId = result.noteId ?? noteId;
        projectId = result.projectId ?? projectId;
        if (result.noteId !== undefined) changedNotes.add(result.noteId);
      }

      const result = {
        revision: current.revision,
        taskIds: [...changedTasks],
        ...(columnId !== undefined ? { columnId } : {}),
        ...(noteId !== undefined ? { noteId } : {}),
        ...(projectId !== undefined ? { projectId } : {}),
      };
      if (origin) {
        const all = [...current.applied, { id: origin.mutationId, ...result }];
        const applied = all.slice(-REMEMBERED_MUTATIONS);
        const forgotten = all.at(-REMEMBERED_MUTATIONS - 1)?.revision ?? current.forgotten;
        current = { ...current, applied, forgotten };
      }
      const json = JSON.stringify(current);
      const bytes = fileBytes(json);
      if (bytes > LIMITS.boardBytes && bytes > savedBytes) {
        throw new BoardError("The board is full. Delete archived tasks or notes to make room.");
      }
      await write(current, json, bytes);
      notify(board, { taskIds: result.taskIds, noteIds: [...changedNotes], actor });
      return { board, ...result };
    });
  }

  function apply(op: BoardOpInput, actor: Actor, options?: ApplyOptions): Promise<SavedOpResult> {
    return applyMany([op], actor, options);
  }

  function subscribe(listener: BoardListener): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  async function close(): Promise<void> {
    closed = true;
    await queue;
    lock?.release();
    lock = null;
  }

  return {
    load,
    snapshot,
    snapshotText,
    session: () => session,
    apply,
    applyMany,
    subscribe,
    close,
  };
}
