import {
  type Activity,
  type Actor,
  type Board,
  type BoardProject,
  type Column,
  columnById,
  LIMITS,
  NO_PRIORITY,
  type Note,
  type Priority,
  priorityById,
  type Task,
} from "./model";
import type { BoardOp, Placement, TaskFields } from "./ops";
import { isProjectPath, normalizeProjectPath } from "./paths";

export interface OpContext {
  actor: Actor;
  /** ISO timestamp. */
  now: string;
  /** Unique ID for comments and checklist items. */
  newId(): string;
}

export interface OpResult {
  board: Board;
  /** Tasks the op created, changed, or deleted. */
  taskIds: string[];
  columnId?: string;
  /** The note the op created or changed. */
  noteId?: string;
  projectId?: string;
}

/** A request the board refuses. The message is written for the user or agent who made it. */
export class BoardError extends Error {
  override name = "BoardError";
}

function findTask(board: Board, taskId: string): Task {
  const task = board.tasks.find((candidate) => candidate.id === taskId);
  if (!task) throw new BoardError(`Task ${taskId} does not exist`);
  return task;
}

function findColumn(board: Board, columnId: string): Column {
  const column = columnById(board, columnId);
  if (column) return column;
  const known = board.columns.map((candidate) => candidate.id).join(", ");
  throw new BoardError(`Column "${columnId}" does not exist. Columns: ${known}`);
}

function findNote(board: Board, noteId: string): Note {
  const note = board.notes.find((candidate) => candidate.id === noteId);
  if (!note) throw new BoardError(`Note ${noteId} does not exist`);
  return note;
}

function findProject(board: Board, projectId: string): BoardProject {
  const project = board.projects.find((candidate) => candidate.id === projectId);
  if (!project) throw new BoardError(`Project "${projectId}" does not exist`);
  return project;
}

/** Two projects with one name, or one folder, could not be told apart in a terminal. */
function checkProject(others: readonly BoardProject[], next: BoardProject): void {
  const name = next.name.toLowerCase();
  const folder = isProjectPath(next.path) ? normalizeProjectPath(next.path) : null;
  for (const other of others) {
    if (other.name.trim().toLowerCase() === name) {
      throw new BoardError(`There is already a project named "${other.name}"`);
    }
    if (folder !== null && isProjectPath(other.path) && normalizeProjectPath(other.path) === folder) {
      throw new BoardError(`The project "${other.name}" already uses the folder ${next.path}`);
    }
  }
}

/** The task field for a project of the board, with its current name. */
function taskProject(board: Board, value: TaskFields["project"]): TaskFields["project"] {
  if (value === null) return null;
  const { id, name } = findProject(board, value.id);
  return { id, name };
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function withActivity(task: Task, ctx: OpContext, text: string): Task {
  const entry: Activity = { at: ctx.now, actor: ctx.actor, text };
  const last = task.activity.at(-1);
  const repeats =
    last?.text === text &&
    last.actor.kind === ctx.actor.kind &&
    last.actor.agentId === ctx.actor.agentId;
  const earlier = repeats ? task.activity.slice(0, -1) : task.activity;
  return { ...task, updatedAt: ctx.now, activity: [...earlier, entry].slice(-LIMITS.activity) };
}

function replaceTask(board: Board, next: Task): Board {
  return { ...board, tasks: board.tasks.map((task) => (task.id === next.id ? next : task)) };
}

/** Inserts `task`, which must not be in `tasks`, at `placement` within its column. */
function insertTask(tasks: readonly Task[], task: Task, placement: Placement): Task[] {
  const next = [...tasks];
  if (placement === "top") {
    const first = next.findIndex((other) => other.columnId === task.columnId);
    next.splice(first === -1 ? next.length : first, 0, task);
    return next;
  }
  if (placement === "bottom") {
    next.push(task);
    return next;
  }
  const anchorId = "beforeId" in placement ? placement.beforeId : placement.afterId;
  const anchor = next.findIndex(
    (other) => other.id === anchorId && other.columnId === task.columnId && !other.archivedAt,
  );
  if (anchor === -1) {
    throw new BoardError(`Task ${anchorId} is not in column "${task.columnId}"`);
  }
  next.splice("beforeId" in placement ? anchor : anchor + 1, 0, task);
  return next;
}

function completion(column: Column, previous: string | null, now: string): string | null {
  return column.done ? (previous ?? now) : null;
}

/** The parts of `task` that change when it lands in `column`. */
function landing(board: Board, task: Task, column: Column, now: string) {
  const from = columnById(board, task.columnId);
  const left = from && !from.done ? from.id : task.completedFrom;
  return {
    columnId: column.id,
    completedAt: completion(column, task.completedAt, now),
    completedFrom: column.done ? left : null,
    pausedAt: column.done ? null : task.pausedAt,
  };
}

function checkBlockers(board: Board, taskId: string | null, blockedBy: readonly string[]): string[] {
  if (blockedBy.length === 0) return [];
  const ids = unique(blockedBy);
  const byId = new Map(board.tasks.map((task) => [task.id, task]));
  for (const id of ids) {
    if (id === taskId) throw new BoardError("A task cannot block itself");
    if (!byId.has(id)) throw new BoardError(`Task ${id} does not exist`);
  }
  if (taskId === null) return ids;
  // Following blockers from here must never lead back to this task.
  const seen = new Set<string>();
  const queue = [...ids];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (id === taskId) throw new BoardError("That would make the tasks block each other");
    if (seen.has(id)) continue;
    seen.add(id);
    queue.push(...(byId.get(id)?.blockedBy ?? []));
  }
  return ids;
}

function describeUpdate(board: Board, fields: Partial<TaskFields>): string {
  const names: Record<keyof TaskFields, string> = {
    title: "title",
    description: "description",
    priority: "priority",
    labels: "labels",
    project: "project",
    assignee: "assignee",
    dueDate: "due date",
    blockedBy: "blockers",
  };
  const keys = Object.keys(fields) as (keyof TaskFields)[];
  if (keys.length === 1) {
    if (keys[0] === "assignee") {
      return fields.assignee ? `assigned to ${fields.assignee.name}` : "removed the assignee";
    }
    if (fields.priority !== undefined) return describePriority(board, fields.priority);
    if (keys[0] === "dueDate") {
      return fields.dueDate ? `set due date to ${fields.dueDate}` : "removed the due date";
    }
  }
  return `updated ${keys.map((key) => names[key]).join(", ")}`;
}

interface Named {
  id: string;
  formerIds: string[];
  name: string;
}

/** `fallback` stands in for a name without Latin letters or digits. */
function slugOf(name: string, fallback: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || fallback;
}

/** True for the ID made from a name, with or without a tail. "todo" also fits "To do". */
function idFitsSlug(id: string, slug: string): boolean {
  if (id.replaceAll("-", "") === slug.replaceAll("-", "")) return true;
  return id.startsWith(`${slug}-`) && /^[a-z0-9]{6}$/.test(id.slice(slug.length + 1));
}

/**
 * The slug as an ID. It gets a random tail when that ID leads, or once led, to another item, so
 * that nobody who still holds the old ID reaches the wrong one.
 */
function freeId(
  slug: string,
  others: readonly Named[],
  retired: readonly string[],
  newId: () => string,
): string {
  const taken = new Set(retired);
  for (const other of others) for (const id of [other.id, ...other.formerIds]) taken.add(id);
  let id = slug;
  while (taken.has(id)) id = `${slug}-${newId().slice(-6)}`;
  return id;
}

/** `item` with an ID that fits its name. */
function withFittingId<Item extends Named>(
  item: Item,
  slug: string,
  items: readonly Item[],
  retired: readonly string[],
  newId: () => string,
): Item {
  if (idFitsSlug(item.id, slug)) return item;
  const others = items.filter((other) => other.id !== item.id);
  const id = freeId(slug, others, retired, newId);
  const formerIds = unique([...item.formerIds, item.id]).filter((former) => former !== id);
  return { ...item, id, formerIds };
}

const columnSlug = (name: string) => slugOf(name, "column");
const prioritySlug = (name: string) => slugOf(name, "priority");

/** Gives a column whose ID does not fit its name a new one, and takes its tasks along. */
export function matchColumnId(board: Board, columnId: string, newId: () => string): Board {
  const { columns, retiredColumnIds } = board;
  const column = findColumn(board, columnId);
  const next = withFittingId(column, columnSlug(column.name), columns, retiredColumnIds, newId);
  if (next === column) return board;
  return {
    ...board,
    columns: columns.map((other) => (other === column ? next : other)),
    tasks: board.tasks.map((task) =>
      task.columnId === column.id ? { ...task, columnId: next.id } : task,
    ),
  };
}

function findPriority(board: Board, priorityId: string): Priority {
  const priority = priorityById(board, priorityId);
  if (priority) return priority;
  const known = [...board.priorities.map(({ id }) => id), NO_PRIORITY].join(", ");
  throw new BoardError(`Priority "${priorityId}" does not exist. Priorities: ${known}`);
}

/** The current ID for a task's `priority` field. */
function taskPriority(board: Board, value: string): string {
  return value === NO_PRIORITY ? NO_PRIORITY : findPriority(board, value).id;
}

function describePriority(board: Board, id: string): string {
  const priority = priorityById(board, id);
  return priority ? `set priority to ${priority.name}` : "removed the priority";
}

function matchPriorityId(board: Board, priority: Priority, newId: () => string): Board {
  const { priorities, retiredPriorityIds } = board;
  const taken = [...retiredPriorityIds, NO_PRIORITY];
  const next = withFittingId(priority, prioritySlug(priority.name), priorities, taken, newId);
  if (next === priority) return board;
  return {
    ...board,
    priorities: priorities.map((other) => (other === priority ? next : other)),
    tasks: board.tasks.map((task) =>
      task.priority === priority.id ? { ...task, priority: next.id } : task,
    ),
  };
}

function merge(
  current: readonly string[],
  add: readonly string[] = [],
  remove: readonly string[] = [],
): string[] {
  return unique([...current, ...add]).filter((value) => !remove.includes(value));
}

/** A list that is already too long may still shrink. */
function checkSize(
  next: readonly string[],
  current: readonly string[],
  limit: number,
  what: string,
): void {
  if (next.length > limit && next.length > current.length) {
    throw new BoardError(`A task holds at most ${limit} ${what}`);
  }
}

function apply(board: Board, op: BoardOp, ctx: OpContext): OpResult {
  switch (op.type) {
    case "task.create": {
      if (board.tasks.length >= LIMITS.tasks) {
        throw new BoardError(`The board is full (${LIMITS.tasks} tasks). Delete archived tasks.`);
      }
      const column = op.columnId === undefined ? board.columns[0]! : findColumn(board, op.columnId);
      const id = `T-${board.nextTaskNumber}`;
      const task: Task = {
        id,
        title: op.fields.title,
        description: op.fields.description ?? "",
        columnId: column.id,
        priority: taskPriority(board, op.fields.priority ?? NO_PRIORITY),
        labels: unique(op.fields.labels ?? []),
        project: taskProject(board, op.fields.project ?? null),
        assignee: op.fields.assignee ?? null,
        dueDate: op.fields.dueDate ?? null,
        blockedBy: checkBlockers(board, null, op.fields.blockedBy ?? []),
        checklist: (op.checklist ?? []).map((text) => ({ id: ctx.newId(), text, done: false })),
        comments: [],
        activity: [{ at: ctx.now, actor: ctx.actor, text: `created in ${column.name}` }],
        createdBy: ctx.actor,
        createdAt: ctx.now,
        updatedAt: ctx.now,
        completedAt: completion(column, null, ctx.now),
        completedFrom: null,
        pausedAt: null,
        archivedAt: null,
      };
      return {
        board: {
          ...board,
          nextTaskNumber: board.nextTaskNumber + 1,
          tasks: insertTask(board.tasks, task, op.placement ?? "bottom"),
        },
        taskIds: [id],
      };
    }
    case "task.update": {
      const task = findTask(board, op.taskId);
      const fields = Object.fromEntries(
        Object.entries(op.fields ?? {}).filter(([, value]) => value !== undefined),
      ) as Partial<TaskFields>;
      for (const field of ["title", "description"] as const) {
        if (op.expect?.[field] !== undefined && op.expect[field] !== task[field]) {
          throw new BoardError(`The ${field} of ${task.id} changed while you were editing it`);
        }
      }
      if (op.addLabels?.length || op.removeLabels?.length) {
        const current = fields.labels ?? task.labels;
        fields.labels = merge(current, op.addLabels, op.removeLabels);
        checkSize(fields.labels, current, LIMITS.labels, "labels");
      }
      if (op.addBlockers?.length || op.removeBlockers?.length) {
        const current = fields.blockedBy ?? task.blockedBy;
        fields.blockedBy = merge(current, op.addBlockers, op.removeBlockers);
        checkSize(fields.blockedBy, current, LIMITS.blockers, "blockers");
      }
      if (Object.keys(fields).length === 0) throw new BoardError("No fields to update");
      if (fields.labels) fields.labels = unique(fields.labels);
      if (fields.priority !== undefined) fields.priority = taskPriority(board, fields.priority);
      if (fields.blockedBy) fields.blockedBy = checkBlockers(board, task.id, fields.blockedBy);
      if (fields.project !== undefined) fields.project = taskProject(board, fields.project);
      const next = withActivity({ ...task, ...fields }, ctx, describeUpdate(board, fields));
      return { board: replaceTask(board, next), taskIds: [task.id] };
    }
    case "task.move": {
      const task = findTask(board, op.taskId);
      if (task.archivedAt) throw new BoardError(`Task ${task.id} is archived. Restore it first.`);
      const column = findColumn(board, op.columnId ?? task.columnId);
      const placement = op.placement ?? "bottom";
      if (typeof placement === "object") {
        const anchorId = "beforeId" in placement ? placement.beforeId : placement.afterId;
        if (anchorId === task.id) {
          throw new BoardError(`Task ${task.id} cannot be placed next to itself`);
        }
      }
      const changedColumn = task.columnId !== column.id;
      const placed: Task = {
        ...task,
        ...landing(board, task, column, ctx.now),
      };
      const verb = changedColumn ? "moved to" : "reordered in";
      const next = withActivity(placed, ctx, `${verb} ${column.name}`);
      const others = board.tasks.filter((other) => other.id !== task.id);
      return {
        board: { ...board, tasks: insertTask(others, next, placement) },
        taskIds: [task.id],
      };
    }
    case "task.pause":
    case "task.resume": {
      const pause = op.type === "task.pause";
      const byId = new Map(board.tasks.map((task) => [task.id, task]));
      const taskIds = unique(op.taskIds).filter((id) => {
        const task = byId.get(id);
        if (!task) throw new BoardError(`Task ${id} does not exist`);
        if (pause && task.archivedAt) {
          throw new BoardError(`Task ${id} is archived. Restore it first.`);
        }
        if (pause && task.completedAt) {
          throw new BoardError(`Task ${id} is already completed.`);
        }
        return Boolean(task.pausedAt) !== pause;
      });
      const changed = new Set(taskIds);
      return {
        board: {
          ...board,
          tasks: board.tasks.map((task) => {
            if (!changed.has(task.id)) return task;
            const next = { ...task, pausedAt: pause ? ctx.now : null };
            return withActivity(next, ctx, pause ? "paused" : "resumed");
          }),
        },
        taskIds,
      };
    }
    case "task.archive":
    case "task.restore": {
      const archive = op.type === "task.archive";
      const byId = new Map(board.tasks.map((task) => [task.id, task]));
      const taskIds = unique(op.taskIds).filter((id) => {
        const task = byId.get(id);
        if (!task) throw new BoardError(`Task ${id} does not exist`);
        return Boolean(task.archivedAt) !== archive;
      });
      const changed = new Set(taskIds);
      return {
        board: {
          ...board,
          tasks: board.tasks.map((task) => {
            if (!changed.has(task.id)) return task;
            const next = {
              ...task,
              archivedAt: archive ? ctx.now : null,
              ...(archive ? { pausedAt: null } : {}),
            };
            return withActivity(next, ctx, archive ? "archived" : "restored");
          }),
        },
        taskIds,
      };
    }
    case "task.delete": {
      const deleted = new Set(op.taskIds);
      const taskIds = [...deleted];
      const existing = new Set(board.tasks.map((task) => task.id));
      for (const id of deleted) {
        if (!existing.has(id)) throw new BoardError(`Task ${id} does not exist`);
      }
      const tasks: Task[] = [];
      for (const task of board.tasks) {
        if (deleted.has(task.id)) continue;
        const blockedBy = task.blockedBy.filter((id) => !deleted.has(id));
        if (blockedBy.length === task.blockedBy.length) tasks.push(task);
        else {
          tasks.push({ ...task, blockedBy });
          taskIds.push(task.id);
        }
      }
      return {
        board: { ...board, tasks },
        taskIds,
      };
    }
    case "comment.add": {
      const task = findTask(board, op.taskId);
      if (task.comments.length >= LIMITS.comments) {
        throw new BoardError(`Task ${task.id} already has ${LIMITS.comments} comments`);
      }
      const comment = { id: ctx.newId(), author: ctx.actor, body: op.body, at: ctx.now };
      const next = { ...task, comments: [...task.comments, comment], updatedAt: ctx.now };
      return { board: replaceTask(board, next), taskIds: [task.id] };
    }
    case "comment.delete": {
      const task = findTask(board, op.taskId);
      const comments = task.comments.filter((comment) => comment.id !== op.commentId);
      if (comments.length === task.comments.length) throw new BoardError("Comment not found");
      const next = withActivity({ ...task, comments }, ctx, "deleted a comment");
      return { board: replaceTask(board, next), taskIds: [task.id] };
    }
    case "checklist.add": {
      const task = findTask(board, op.taskId);
      if (task.checklist.length >= LIMITS.checklist) {
        throw new BoardError(`Task ${task.id} already has ${LIMITS.checklist} checklist items`);
      }
      const item = { id: ctx.newId(), text: op.text, done: false };
      const checklist = [...task.checklist, item];
      const next = withActivity({ ...task, checklist }, ctx, `added "${op.text}"`);
      return { board: replaceTask(board, next), taskIds: [task.id] };
    }
    case "checklist.update": {
      const task = findTask(board, op.taskId);
      const current = task.checklist.find((item) => item.id === op.itemId);
      if (!current) throw new BoardError(`Checklist item ${op.itemId} not found on ${task.id}`);
      if (op.expectText !== undefined && op.expectText !== current.text) {
        throw new BoardError("That checklist item changed while you were editing it");
      }
      const checklist = task.checklist.map((item) =>
        item.id === op.itemId
          ? { ...item, text: op.text ?? item.text, done: op.done ?? item.done }
          : item,
      );
      let verb = "edited";
      if (op.done !== undefined && op.done !== current.done) verb = op.done ? "checked" : "unchecked";
      const next = withActivity({ ...task, checklist }, ctx, `${verb} "${op.text ?? current.text}"`);
      return { board: replaceTask(board, next), taskIds: [task.id] };
    }
    case "checklist.remove": {
      const task = findTask(board, op.taskId);
      const checklist = task.checklist.filter((item) => item.id !== op.itemId);
      if (checklist.length === task.checklist.length) {
        throw new BoardError(`Checklist item ${op.itemId} not found on ${task.id}`);
      }
      const next = withActivity({ ...task, checklist }, ctx, "removed a checklist item");
      return { board: replaceTask(board, next), taskIds: [task.id] };
    }
    case "column.create": {
      if (board.columns.length >= LIMITS.columns) {
        throw new BoardError(`A board holds at most ${LIMITS.columns} columns`);
      }
      const column: Column = {
        id: freeId(columnSlug(op.name), board.columns, board.retiredColumnIds, ctx.newId),
        formerIds: [],
        name: op.name,
        tone: op.tone ?? (op.done ? "success" : "muted"),
        done: op.done ?? false,
        wipLimit: op.wipLimit ?? null,
      };
      const columns = [...board.columns];
      columns.splice(op.index ?? columns.length, 0, column);
      return { board: { ...board, columns }, taskIds: [], columnId: column.id };
    }
    case "column.update": {
      const column = findColumn(board, op.columnId);
      const next: Column = {
        ...column,
        name: op.name ?? column.name,
        tone: op.tone ?? column.tone,
        done: op.done ?? column.done,
        wipLimit: op.wipLimit === undefined ? column.wipLimit : op.wipLimit,
      };
      const taskIds: string[] = [];
      const tasks = board.tasks.map((task) => {
        if (task.columnId !== column.id) return task;
        const completedAt = completion(next, task.completedAt, ctx.now);
        const pausedAt = next.done ? null : task.pausedAt;
        if (completedAt === task.completedAt && pausedAt === task.pausedAt) return task;
        taskIds.push(task.id);
        const updatedTask = { ...task, completedAt, pausedAt };
        if (completedAt === task.completedAt) return updatedTask;
        const text = next.done ? "completed" : "reopened";
        const reason = `${text}: ${next.name} is ${next.done ? "now" : "no longer"} a done column`;
        return withActivity(updatedTask, ctx, reason);
      });
      const columns = board.columns.map((other) => (other.id === column.id ? next : other));
      const updated = { ...board, columns, tasks };
      const renamed =
        next.name === column.name ? updated : matchColumnId(updated, column.id, ctx.newId);
      return {
        board: renamed,
        taskIds: renamed === updated
          ? taskIds
          : renamed.tasks.filter((task, index) => task !== board.tasks[index]).map((task) => task.id),
        columnId: columnById(renamed, column.id)!.id,
      };
    }
    case "column.move": {
      const column = findColumn(board, op.columnId);
      const columns = board.columns.filter((other) => other.id !== column.id);
      columns.splice(op.index, 0, column);
      return { board: { ...board, columns }, taskIds: [], columnId: column.id };
    }
    case "column.delete": {
      const column = findColumn(board, op.columnId);
      if (board.columns.length === 1) throw new BoardError("The board needs at least one column");
      const occupants = board.tasks.filter((task) => task.columnId === column.id);
      const columns = board.columns.filter((other) => other.id !== column.id);
      const retiredColumnIds = [...board.retiredColumnIds, column.id, ...column.formerIds];
      if (occupants.length === 0) {
        return { board: { ...board, columns, retiredColumnIds }, taskIds: [] };
      }
      if (!op.moveTasksTo) {
        throw new BoardError(
          `Column "${column.name}" still holds ${occupants.length} tasks (archived ones included). Set moveTasksTo.`,
        );
      }
      const target = findColumn(board, op.moveTasksTo);
      if (target.id === column.id) throw new BoardError("Move the tasks to a different column");
      const moved = occupants.map((task) =>
        withActivity(
          { ...task, ...landing(board, task, target, ctx.now) },
          ctx,
          `moved to ${target.name}`,
        ),
      );
      const rest = board.tasks.filter((task) => task.columnId !== column.id);
      return {
        board: { ...board, columns, retiredColumnIds, tasks: [...rest, ...moved] },
        taskIds: moved.map((task) => task.id),
        columnId: target.id,
      };
    }
    case "priority.create": {
      if (board.priorities.length >= LIMITS.priorities) {
        throw new BoardError(`A board holds at most ${LIMITS.priorities} priorities`);
      }
      const taken = [...board.retiredPriorityIds, NO_PRIORITY];
      const priority: Priority = {
        id: freeId(prioritySlug(op.name), board.priorities, taken, ctx.newId),
        formerIds: [],
        name: op.name,
        tone: op.tone ?? "muted",
      };
      const priorities = [...board.priorities];
      priorities.splice(op.index ?? priorities.length, 0, priority);
      return { board: { ...board, priorities }, taskIds: [] };
    }
    case "priority.update": {
      const priority = findPriority(board, op.priorityId);
      const next = { ...priority, name: op.name ?? priority.name, tone: op.tone ?? priority.tone };
      const priorities = board.priorities.map((other) => (other === priority ? next : other));
      const updated = { ...board, priorities };
      const renamed =
        next.name === priority.name ? updated : matchPriorityId(updated, next, ctx.newId);
      const taskIds = renamed === updated
        ? []
        : renamed.tasks.filter((task, index) => task !== board.tasks[index]).map((task) => task.id);
      return { board: renamed, taskIds };
    }
    case "priority.move": {
      const priority = findPriority(board, op.priorityId);
      const priorities = board.priorities.filter((other) => other !== priority);
      priorities.splice(op.index, 0, priority);
      return { board: { ...board, priorities }, taskIds: [] };
    }
    case "priority.delete": {
      const priority = findPriority(board, op.priorityId);
      const count = board.tasks.filter((task) => task.priority === priority.id).length;
      if (count > 0 && op.moveTasksTo === undefined) {
        throw new BoardError(
          `${count} tasks have the priority "${priority.name}" (archived ones included). Set moveTasksTo.`,
        );
      }
      const target = taskPriority(board, op.moveTasksTo ?? NO_PRIORITY);
      if (target === priority.id) throw new BoardError("Give the tasks a different priority");
      const taskIds: string[] = [];
      const tasks = board.tasks.map((task) => {
        if (task.priority !== priority.id) return task;
        taskIds.push(task.id);
        return withActivity({ ...task, priority: target }, ctx, describePriority(board, target));
      });
      return {
        board: {
          ...board,
          priorities: board.priorities.filter((other) => other !== priority),
          retiredPriorityIds: [...board.retiredPriorityIds, priority.id, ...priority.formerIds],
          tasks,
        },
        taskIds,
      };
    }
    case "project.create": {
      if (board.projects.length >= LIMITS.projects) {
        throw new BoardError(`A board holds at most ${LIMITS.projects} projects`);
      }
      const project = { id: `prj_${ctx.newId()}`, name: op.name, path: op.path ?? null };
      checkProject(board.projects, project);
      const projects = [...board.projects, project];
      return { board: { ...board, projects }, taskIds: [], projectId: project.id };
    }
    case "project.update": {
      const project = findProject(board, op.projectId);
      if (op.name === undefined && op.path === undefined) throw new BoardError("No fields to update");
      const path = op.path === undefined ? project.path : op.path;
      const next = { ...project, name: op.name ?? project.name, path };
      checkProject(board.projects.filter((other) => other !== project), next);
      const projects = board.projects.map((other) => (other === project ? next : other));
      // Not an edit of the tasks, so it leaves no trace in them.
      const taskIds: string[] = [];
      const tasks =
        next.name === project.name
          ? board.tasks
          : board.tasks.map((task) => {
              if (task.project?.id !== project.id) return task;
              taskIds.push(task.id);
              return { ...task, project: { id: project.id, name: next.name } };
            });
      return { board: { ...board, projects, tasks }, taskIds, projectId: project.id };
    }
    case "project.delete": {
      const project = findProject(board, op.projectId);
      const taskIds: string[] = [];
      const tasks = board.tasks.map((task) => {
        if (task.project?.id !== project.id) return task;
        taskIds.push(task.id);
        return withActivity({ ...task, project: null }, ctx, `removed the project ${project.name}`);
      });
      const projects = board.projects.filter((other) => other !== project);
      return { board: { ...board, projects, tasks }, taskIds, projectId: project.id };
    }
    case "note.create": {
      if (board.notes.length >= LIMITS.notes) {
        throw new BoardError(`The board holds at most ${LIMITS.notes} notes`);
      }
      const note: Note = {
        id: `N-${board.nextNoteNumber}`,
        title: op.title ?? "",
        body: op.body ?? "",
        createdBy: ctx.actor,
        createdAt: ctx.now,
        updatedBy: ctx.actor,
        updatedAt: ctx.now,
      };
      return {
        board: {
          ...board,
          nextNoteNumber: board.nextNoteNumber + 1,
          notes: [...board.notes, note],
        },
        taskIds: [],
        noteId: note.id,
      };
    }
    case "note.update": {
      const note = findNote(board, op.noteId);
      for (const field of ["title", "body", "updatedAt"] as const) {
        if (op.expect?.[field] !== undefined && op.expect[field] !== note[field]) {
          const what = field === "updatedAt" ? "note" : field === "body" ? "text" : "title";
          const subject = what === "note" ? `Note ${note.id}` : `The ${what} of ${note.id}`;
          throw new BoardError(`${subject} changed since you read it`);
        }
      }
      if (op.title === undefined && op.body === undefined && op.append === undefined) {
        throw new BoardError("No fields to update");
      }
      let body = op.body ?? note.body;
      if (op.append !== undefined) {
        body = body && !body.endsWith("\n") ? `${body}\n${op.append}` : `${body}${op.append}`;
        if (body.length > LIMITS.noteBody) {
          throw new BoardError(`A note holds at most ${LIMITS.noteBody} characters`);
        }
      }
      const next = {
        ...note,
        title: op.title ?? note.title,
        body,
        updatedBy: ctx.actor,
        updatedAt: ctx.now,
      };
      const notes = board.notes.map((other) => (other === note ? next : other));
      return { board: { ...board, notes }, taskIds: [], noteId: note.id };
    }
    case "note.delete": {
      const note = findNote(board, op.noteId);
      const notes = board.notes.filter((other) => other !== note);
      return { board: { ...board, notes }, taskIds: [], noteId: note.id };
    }
    case "notice.dismiss":
      return {
        board: { ...board, notice: board.notice === op.text ? null : board.notice },
        taskIds: [],
      };
  }
}

/** Applies one op without mutating `board`. Throws `BoardError` when the op is refused. */
export function applyOp(board: Board, op: BoardOp, ctx: OpContext): OpResult {
  const result = apply(board, op, ctx);
  return { ...result, board: { ...result.board, revision: board.revision + 1 } };
}
