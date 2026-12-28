import { z } from "zod";

/** Colors of columns and priorities. The first five are the theme's own; the client picks the rest. */
export const TONES = [
  "muted",
  "accent",
  "warning",
  "success",
  "danger",
  "orange",
  "yellow",
  "lime",
  "teal",
  "blue",
  "indigo",
  "purple",
  "pink",
  "brown",
] as const;
export const toneSchema = z.enum(TONES);
export type Tone = z.infer<typeof toneSchema>;

export const LIMITS = {
  title: 300,
  description: 20_000,
  comment: 10_000,
  label: 40,
  labels: 20,
  blockers: 50,
  checklistText: 500,
  checklist: 100,
  comments: 200,
  activity: 60,
  columns: 12,
  columnName: 40,
  priorities: 12,
  priorityName: 40,
  projects: 200,
  projectName: 100,
  projectPath: 4096,
  tasks: 5_000,
  notes: 500,
  noteTitle: 200,
  noteBody: 50_000,
  /** Tasks an agent can name in one call. */
  batch: 50,
  /** Every app gets the whole board as one line after each change, so it has to stay small. */
  boardBytes: 20 * 1024 * 1024,
} as const;

export const actorSchema = z.object({
  kind: z.enum(["user", "agent"]),
  /** Agent ID when `kind` is "agent". */
  agentId: z.string().optional(),
  provider: z.string().optional(),
  name: z.string(),
});
export type Actor = z.infer<typeof actorSchema>;
export const USER: Actor = { kind: "user", name: "You" };
/** Marks the ID of an agent that is known only by its name in a terminal. */
export const TERMINAL_AGENT_PREFIX = "terminal:";

/** The project of a task. The name is the one in the board's list. */
export const projectSchema = z.object({ id: z.string(), name: z.string() });
export type TaskProject = z.infer<typeof projectSchema>;

const checklistItemSchema = z.object({
  id: z.string(),
  text: z.string(),
  done: z.boolean(),
});

const commentSchema = z.object({
  id: z.string(),
  author: actorSchema,
  body: z.string(),
  at: z.string(),
});

const activitySchema = z.object({ at: z.string(), actor: actorSchema, text: z.string() });
export type Activity = z.infer<typeof activitySchema>;

const columnSchema = z.object({
  /** Made from the name, and replaced when the column is renamed. */
  id: z.string(),
  /** Earlier IDs. They still lead here, for whoever read the board before a rename. */
  formerIds: z.array(z.string()).default([]),
  name: z.string(),
  tone: toneSchema,
  /** Tasks entering a done column are completed; leaving it reopens them. */
  done: z.boolean(),
  /** Soft work-in-progress limit. The UI warns above it; nothing is blocked. */
  wipLimit: z.number().int().positive().nullable(),
});
export type Column = z.infer<typeof columnSchema>;

const prioritySchema = z.object({
  /** Made from the name, and replaced when the priority is renamed. */
  id: z.string(),
  formerIds: z.array(z.string()).default([]),
  name: z.string(),
  tone: toneSchema,
});
export type Priority = z.infer<typeof prioritySchema>;

const boardProjectSchema = projectSchema.extend({
  /** Absolute folder. Tasks created from a terminal inside it get this project. */
  path: z.string().nullable().default(null),
});
export type BoardProject = z.infer<typeof boardProjectSchema>;

/** In place of a priority ID on a task that has none. */
export const NO_PRIORITY = "none";

const taskSchema = z.object({
  /** Short, stable, human-readable: "T-12". */
  id: z.string(),
  title: z.string(),
  /** Markdown. */
  description: z.string(),
  columnId: z.string(),
  /** ID of one of the board's priorities, or `NO_PRIORITY`. */
  priority: z.string(),
  labels: z.array(z.string()),
  project: projectSchema.nullable(),
  assignee: actorSchema.nullable(),
  /** "YYYY-MM-DD". */
  dueDate: z.string().nullable(),
  /** IDs of tasks that must be completed first. */
  blockedBy: z.array(z.string()),
  checklist: z.array(checklistItemSchema),
  comments: z.array(commentSchema),
  activity: z.array(activitySchema),
  createdBy: actorSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  completedAt: z.string().nullable(),
  /** The open column it was completed from. Reopening returns it there. */
  completedFrom: z.string().nullable().default(null),
  pausedAt: z.string().nullable().default(null),
  archivedAt: z.string().nullable(),
});
export type Task = z.infer<typeof taskSchema>;

const noteSchema = z.object({
  /** Short, stable, human-readable: "N-3". */
  id: z.string(),
  /** Kept as typed, and may be empty. */
  title: z.string(),
  /** Plain text. */
  body: z.string(),
  createdBy: actorSchema,
  createdAt: z.string(),
  updatedBy: actorSchema,
  updatedAt: z.string(),
});
export type Note = z.infer<typeof noteSchema>;

/** The title, or the first line with text, for lists. */
export function noteLabel(note: Pick<Note, "title" | "body">): string {
  const line = note.title.trim() || note.body.trim().split("\n")[0]!.trim();
  return line.slice(0, LIMITS.noteTitle) || "Untitled note";
}

export const appliedSchema = z.array(z.object({
  id: z.string(),
  revision: z.number(),
  taskIds: z.array(z.string()).optional(),
  columnId: z.string().optional(),
  noteId: z.string().optional(),
  projectId: z.string().optional(),
}));

function defaultPriorities(): Priority[] {
  const priority = (id: string, name: string, tone: Tone) => ({ id, formerIds: [], name, tone });
  return [
    priority("urgent", "Urgent", "danger"),
    priority("high", "High", "warning"),
    priority("medium", "Medium", "accent"),
    priority("low", "Low", "muted"),
  ];
}

export const boardSchema = z.object({
  version: z.literal(1),
  /** Differs for a board that replaced another one, whose task IDs start over. */
  id: z.string().default(""),
  /** Increments on every applied op. */
  revision: z.number().int().nonnegative(),
  nextTaskNumber: z.number().int().positive(),
  columns: z.array(columnSchema).min(1),
  /** Array order is the display order inside each column. */
  tasks: z.array(taskSchema),
  /** IDs of deleted columns. They are not used again. */
  retiredColumnIds: z.array(z.string()).default([]),
  /** Most important first. Boards from before they could be edited get the ones they had. */
  priorities: z.array(prioritySchema).default(defaultPriorities),
  retiredPriorityIds: z.array(z.string()).default([]),
  projects: z.array(boardProjectSchema).default([]),
  /** In the order they were created. */
  notes: z.array(noteSchema).default([]),
  nextNoteNumber: z.number().int().positive().default(1),
  /** Recent client mutations the board contains, so that a repeated one is not applied twice. */
  applied: appliedSchema.default([]),
  /** The revision of the latest mutation that `applied` no longer lists. */
  forgotten: z.number().default(0),
  /** What loading the board file had to change, written for the user, until they dismiss it. */
  notice: z.string().nullable().default(null),
});
export type Board = z.infer<typeof boardSchema>;

/** What a new board starts with. From then on the saved board is the only source. */
export function createDefaultBoard(): Board {
  const column = (id: string, name: string, tone: Tone, done = false): Column => ({
    id,
    formerIds: [],
    name,
    tone,
    done,
    wipLimit: null,
  });
  return {
    version: 1,
    id: "",
    revision: 0,
    nextTaskNumber: 1,
    columns: [
      column("backlog", "Backlog", "muted"),
      column("todo", "To do", "muted"),
      column("in-progress", "In progress", "accent"),
      column("review", "Review", "warning"),
      column("done", "Done", "success", true),
    ],
    tasks: [],
    retiredColumnIds: [],
    priorities: defaultPriorities(),
    retiredPriorityIds: [],
    projects: [],
    notes: [],
    nextNoteNumber: 1,
    applied: [],
    forgotten: 0,
    notice: null,
  };
}

/** Positions of open tasks in board order. Reuse the index when formatting multiple tasks. */
export function openTaskOrder(board: Pick<Board, "tasks">): Map<string, number> {
  const order = new Map<string, number>();
  for (const [index, task] of board.tasks.entries()) {
    if (!task.archivedAt && !task.completedAt) order.set(task.id, index);
  }
  return order;
}

/** IDs of open blockers in board order. */
export function openBlockerIds(order: ReadonlyMap<string, number>, task: Pick<Task, "blockedBy">): string[] {
  if (task.blockedBy.length === 0) return [];
  return [...new Set(task.blockedBy)]
    .filter((id) => order.has(id))
    .sort((a, b) => order.get(a)! - order.get(b)!);
}

/** The item with this ID now, or the one that had it before a rename. */
function byCurrentOrFormerId<Item extends { id: string; formerIds: string[] }>(
  items: readonly Item[],
  id: string | null | undefined,
): Item | undefined {
  if (id === null || id === undefined) return undefined;
  return items.find((item) => item.id === id) ?? items.find((item) => item.formerIds.includes(id));
}

export function columnById(
  board: Pick<Board, "columns">,
  id: string | null | undefined,
): Column | undefined {
  return byCurrentOrFormerId(board.columns, id);
}

/** Undefined for `NO_PRIORITY`. */
export function priorityById(
  board: Pick<Board, "priorities">,
  id: string | null | undefined,
): Priority | undefined {
  return byCurrentOrFormerId(board.priorities, id);
}

export function columnTasks(board: Pick<Board, "tasks">, columnId: string): Task[] {
  return board.tasks.filter((task) => task.columnId === columnId && !task.archivedAt);
}
