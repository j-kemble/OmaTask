import { resolve as resolvePath } from "node:path";
import { z } from "zod";
import {
  type Actor,
  type Board,
  type Column,
  columnById,
  columnTasks,
  LIMITS,
  NO_PRIORITY,
  type Note,
  noteLabel,
  openBlockerIds,
  openTaskOrder,
  type Priority,
  priorityById,
  type Task,
  type TaskProject,
  type BoardProject,
  TERMINAL_AGENT_PREFIX,
  TONES,
  toneSchema,
  USER,
} from "./model";
import {
  type BoardOpInput,
  dueDateSchema,
  type Placement,
  type TaskFields,
  titleSchema,
} from "./ops";
import { BoardError } from "./reducer";
import { isProjectPath, normalizeProjectPath } from "./paths";
import type { BoardStore } from "./store";

/** Who runs a command, and from which folder. */
export interface Caller {
  actor: Actor;
  cwd: string;
  signal?: AbortSignal;
}

export interface CommandResult {
  text: string;
  isError?: boolean;
  /** The same for programs, printed by `--json`. */
  data?: unknown;
}

export interface Command {
  name: string;
  title: string;
  description: string;
  input: z.ZodObject;
  run(input: unknown, caller: Caller): Promise<CommandResult>;
}

type Output = string | { text: string; data: unknown };

function defineCommand<Shape extends z.ZodRawShape>(definition: {
  name: string;
  title: string;
  description: string;
  input: z.ZodObject<Shape>;
  execute(input: z.infer<z.ZodObject<Shape>>, caller: Caller): Promise<Output> | Output;
}): Command {
  const { execute, ...rest } = definition;
  return {
    ...rest,
    input: rest.input as unknown as z.ZodObject,
    async run(raw, caller) {
      const parsed = definition.input.strict().safeParse(raw);
      if (!parsed.success) return { isError: true, text: z.prettifyError(parsed.error) };
      try {
        const output = await execute(parsed.data, caller);
        return typeof output === "string" ? { text: output } : output;
      } catch (error) {
        if (error instanceof BoardError) return { isError: true, text: error.message };
        throw error;
      }
    },
  };
}

const labelSchema = z.string().trim().min(1).max(LIMITS.label);
const checklistTextSchema = z.string().trim().min(1).max(LIMITS.checklistText);
const priorityInput = z
  .string()
  .describe(`Priority id or name as listed by "omatask list", or "${NO_PRIORITY}".`);
const priorityNameSchema = z.string().trim().min(1).max(LIMITS.priorityName);
const columnNameSchema = z.string().trim().min(1).max(LIMITS.columnName);

/** At most one of these. Flat, because some providers reject unions in tool schemas. */
const positionFields = {
  position: z.enum(["top", "bottom"]).optional().describe("End of the column to use."),
  index: z.number().int().min(1).optional().describe("1-based place in the column."),
  beforeId: z.string().min(1).optional().describe("Place before this task."),
  afterId: z.string().min(1).optional().describe("Place after this task."),
};
type PositionInput = z.infer<z.ZodObject<typeof positionFields>>;

function resolvePlacement(columnIds: readonly string[], input: PositionInput): Placement {
  const { position, index, beforeId, afterId } = input;
  const given = [position, index, beforeId, afterId].filter((value) => value !== undefined);
  if (given.length > 1) {
    throw new BoardError("Use only one of position, index, beforeId, and afterId");
  }
  if (beforeId !== undefined) return { beforeId };
  if (afterId !== undefined) return { afterId };
  if (index === undefined) return position ?? "bottom";
  const next = columnIds[index - 1];
  if (index === 1) return "top";
  return next === undefined ? "bottom" : { beforeId: next };
}

function formatColumnsHeader(board: Board): string {
  const parts = board.columns.map((c) => {
    const flags: string[] = [];
    if (c.done) flags.push("done");
    if (c.wipLimit !== null) flags.push(`wip:${c.wipLimit}`);
    const suffix = flags.length ? ` [${flags.join(", ")}]` : "";
    return `${c.id} (${c.name}${suffix})`;
  });
  return `Columns: ${parts.join(", ")}`;
}

function formatPriorities(board: Board): string {
  const parts = board.priorities.map(({ id, name }) => `${id} (${name})`);
  return `Priorities, highest first: ${[...parts, NO_PRIORITY].join(", ")}`;
}

interface Named {
  id: string;
  name: string;
}

/** Finds an item by ID, then by name, then by an ID it had before a rename. */
function resolveNamed<Item extends Named>(
  what: { one: string; many: string },
  items: readonly Item[],
  value: string,
  byFormerId: (id: string) => Item | undefined,
): Item {
  const trimmed = value.trim();
  const byId = items.find((item) => item.id === trimmed);
  if (byId) return byId;

  const lower = trimmed.toLowerCase();
  const byName = items.filter((item) => item.name.trim().toLowerCase() === lower);
  if (byName.length === 1) return byName[0]!;
  if (byName.length > 1) {
    throw new BoardError(
      `${what.one} name "${value}" matches multiple ${what.many}: ${byName.map((item) => item.id).join(", ")}. Use a ${what.one.toLowerCase()} id.`,
    );
  }
  const renamed = byFormerId(trimmed);
  if (renamed) return renamed;
  const known = items.map((item) => `${item.id} (${item.name})`).join(", ");
  const list = `${what.many[0]!.toUpperCase()}${what.many.slice(1)}`;
  throw new BoardError(`${what.one} "${value}" does not exist. ${list}: ${known}`);
}

function resolveColumn(board: Board, value: string): Column {
  const what = { one: "Column", many: "columns" };
  return resolveNamed(what, board.columns, value, (id) => columnById(board, id));
}

function resolvePriority(board: Board, value: string): Priority {
  const what = { one: "Priority", many: "priorities" };
  return resolveNamed(what, board.priorities, value, (id) => priorityById(board, id));
}

/** The value for a task's `priority` field. */
function resolveTaskPriority(board: Board, value: string): string {
  if (value.trim().toLowerCase() === NO_PRIORITY) return NO_PRIORITY;
  return resolvePriority(board, value).id;
}

/** Everyone the board mentions, latest first, so that they can be named without knowing their ID. */
function knownAgents(board: Board): Actor[] {
  const agents = new Map<string, Actor>();
  const add = (actor: Actor | null) => {
    if (actor?.kind === "agent" && actor.agentId && !agents.has(actor.agentId)) {
      agents.set(actor.agentId, actor);
    }
  };
  const tasks = [...board.tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  for (const task of tasks) {
    add(task.assignee);
    for (const entry of task.activity.toReversed()) add(entry.actor);
    for (const comment of task.comments.toReversed()) add(comment.author);
    add(task.createdBy);
  }
  return [...agents.values()];
}

function resolveAssignee(board: Board, value: string | null, caller: Caller): Actor | null {
  if (value === null) return null;
  const trimmed = value.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "me") return caller.actor;
  if (lower === "user") return USER;
  if (trimmed === caller.actor.agentId || trimmed === caller.actor.name) return caller.actor;
  const agents = knownAgents(board);
  const byId = agents.find((agent) => agent.agentId === trimmed);
  if (byId) return byId;
  if (trimmed.startsWith(TERMINAL_AGENT_PREFIX)) {
    const name = trimmed.slice(TERMINAL_AGENT_PREFIX.length).trim();
    if (!name) throw new BoardError("A terminal agent needs a name");
    return { kind: "agent", agentId: `${TERMINAL_AGENT_PREFIX}${name}`, name };
  }
  const byName = agents.filter((agent) => agent.name.trim().toLowerCase() === lower);
  if (byName.length === 1) return byName[0]!;
  if (byName.length > 1) {
    const ids = byName.map((agent) => agent.agentId).join(", ");
    throw new BoardError(`"${value}" matches multiple agents: ${ids}. Use an agent id.`);
  }
  throw new BoardError(
    `Nobody on the board is called "${value}". Use "me", "user", or "${TERMINAL_AGENT_PREFIX}NAME" for a new name.`,
  );
}

function matchProject(board: Board, value: string): BoardProject {
  const trimmed = value.trim();
  const byId = board.projects.find((project) => project.id === trimmed);
  if (byId) return byId;
  const lower = trimmed.toLowerCase();
  const matches = board.projects.filter((project) => project.name.trim().toLowerCase() === lower);
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) {
    const ids = matches.map((project) => project.id).join(", ");
    throw new BoardError(`Project "${value}" matches multiple projects: ${ids}. Use a project id.`);
  }
  const add = `Add it with: omatask projects create --name "${trimmed}"`;
  if (board.projects.length === 0) throw new BoardError(`Project "${value}" not found. ${add}`);
  const known = board.projects.map((project) => project.name).join(", ");
  throw new BoardError(`Project "${value}" not found. Projects: ${known}. ${add}`);
}

const taskProject = ({ id, name }: BoardProject): TaskProject => ({ id, name });

/** The project whose folder holds `cwd`, taking the deepest when folders nest. */
function projectAt(board: Board, cwd: string): TaskProject | null {
  let deepest: BoardProject | undefined;
  let depth = 0;
  for (const project of board.projects) {
    if (!isProjectPath(project.path)) continue;
    const path = normalizeProjectPath(project.path);
    if (path.length > depth && (cwd === path || cwd.startsWith(path === "/" ? "/" : `${path}/`))) {
      deepest = project;
      depth = path.length;
    }
  }
  return deepest ? taskProject(deepest) : null;
}

function formatProjects(board: Board): string {
  if (board.projects.length === 0) return "No projects.";
  const counts = new Map<string, number>();
  for (const { project, archivedAt } of board.tasks) {
    if (project && !archivedAt) counts.set(project.id, (counts.get(project.id) ?? 0) + 1);
  }
  const lines = board.projects.map((project) => {
    const count = counts.get(project.id) ?? 0;
    const tasks = `${count} task${count === 1 ? "" : "s"}`;
    return `- ${project.name} (${project.id})  ${project.path ?? "no folder"} · ${tasks}`;
  });
  return [`Projects: ${board.projects.length}`, ...lines].join("\n");
}

function formatTaskSummary(task: Task, openOrder: ReadonlyMap<string, number>): string {
  const meta: string[] = [];
  if (task.priority !== NO_PRIORITY) meta.push(`[${task.priority}]`);
  if (task.project) meta.push(`project:${task.project.name}`);
  if (task.assignee) meta.push(`@${task.assignee.name}`);
  if (task.labels.length > 0) meta.push(task.labels.map((l) => `#${l}`).join(" "));
  if (task.dueDate) meta.push(`due:${task.dueDate}`);
  if (task.checklist.length > 0) {
    const doneCount = task.checklist.filter((item) => item.done).length;
    meta.push(`checklist:${doneCount}/${task.checklist.length}`);
  }
  const blockers = openBlockerIds(openOrder, task);
  if (blockers.length > 0) {
    meta.push(`blocked:${blockers.join(",")}`);
  }
  if (task.pausedAt && !task.archivedAt) meta.push("[paused]");
  if (task.archivedAt) meta.push("[archived]");
  const tail = meta.length > 0 ? `  ${meta.join(" · ")}` : "";
  return `- ${task.id} ${task.title}${tail}`;
}

/** A user is one person; agents are told apart by ID. */
function isActor(actor: Actor | null, other: Actor): boolean {
  return actor?.kind === other.kind && actor.agentId === other.agentId;
}

function formatActor(actor: Actor): string {
  return actor.kind === "agent" && actor.agentId
    ? `${actor.name} (${actor.provider ?? "agent"}:${actor.agentId})`
    : `${actor.name} (${actor.kind})`;
}

function formatTaskDetail(
  board: Board, task: Task, byId: ReadonlyMap<string, Task>, blocks: readonly Task[],
): string {
  const column = board.columns.find((c) => c.id === task.columnId);
  const status = task.archivedAt
    ? "archived"
    : task.completedAt
      ? "completed"
      : task.pausedAt
        ? "paused"
        : "open";
  const lines: string[] = [
    `# ${task.id}: ${task.title}`,
    `Column: ${column ? `${column.name} (${column.id})` : task.columnId}`,
    `Status: ${status} | Priority: ${task.priority}`,
    `Project: ${task.project ? `${task.project.name} (${task.project.id})` : "none"}`,
    `Assignee: ${task.assignee ? formatActor(task.assignee) : "unassigned"}`,
    `Labels: ${task.labels.length ? task.labels.join(", ") : "none"}`,
    `Due: ${task.dueDate ?? "none"}`,
    `Created: ${task.createdAt} by ${formatActor(task.createdBy)} | Updated: ${task.updatedAt}`,
  ];
  if (task.completedAt) lines.push(`Completed: ${task.completedAt}`);
  if (task.pausedAt) lines.push(`Paused: ${task.pausedAt}`);
  if (task.archivedAt) lines.push(`Archived: ${task.archivedAt}`);

  lines.push("", "Description:", task.description.trim() ? task.description : "(none)");

  lines.push("", "Checklist:");
  if (task.checklist.length === 0) {
    lines.push("(none)");
  } else {
    for (const item of task.checklist) {
      lines.push(`- [${item.done ? "x" : " "}] (${item.id}) ${item.text}`);
    }
  }

  const blockerLines = task.blockedBy.map((id) => {
    const other = byId.get(id);
    if (!other) return `- ${id} (missing)`;
    const st = other.archivedAt ? "archived" : other.completedAt ? "done" : "open";
    return `- ${other.id} [${st}] ${other.title}`;
  });
  lines.push("", "Blocked by:", ...(blockerLines.length ? blockerLines : ["(none)"]));

  const blocksLines = blocks.map((other) => {
    const st = other.archivedAt ? "archived" : other.completedAt ? "done" : "open";
    return `- ${other.id} [${st}] ${other.title}`;
  });
  lines.push("", "Blocks:", ...(blocksLines.length ? blocksLines : ["(none)"]));

  lines.push("", `Comments (${task.comments.length}):`);
  if (task.comments.length === 0) {
    lines.push("(none)");
  } else {
    for (const c of task.comments) {
      lines.push(`- (${c.id}) ${c.at} ${c.author.name}: ${c.body}`);
    }
  }

  const recentLimit = 15;
  const recent = task.activity.slice(-recentLimit);
  const activityHeader =
    task.activity.length > recentLimit
      ? `Recent activity (last ${recentLimit} of ${task.activity.length}):`
      : `Recent activity (${task.activity.length}):`;
  lines.push("", activityHeader);
  if (recent.length === 0) {
    lines.push("(none)");
  } else {
    for (const a of recent) {
      lines.push(`- ${a.at} ${a.actor.name}: ${a.text}`);
    }
  }

  return lines.join("\n");
}

const NOTE_PREVIEW = 120;

function formatNoteSummary(note: Note): string {
  const preview = note.body.replace(/\s+/g, " ").trim();
  const short = preview.length > NOTE_PREVIEW ? `${preview.slice(0, NOTE_PREVIEW)}…` : preview;
  const meta = `${note.body.length} chars · updated ${note.updatedAt} by ${note.updatedBy.name}`;
  return `- ${note.id} ${noteLabel(note)}  (${meta})${short ? `\n  ${short}` : ""}`;
}

function formatNoteDetail(note: Note): string {
  return [
    `# ${note.id}: ${noteLabel(note)}`,
    `Title: ${note.title.trim() || "(none)"}`,
    `Created: ${note.createdAt} by ${formatActor(note.createdBy)}`,
    `Updated: ${note.updatedAt} by ${formatActor(note.updatedBy)}`,
    "",
    note.body || "(empty)",
  ].join("\n");
}

/** Where `placement` lands in `ids`. An unknown anchor is left for the reducer to refuse. */
function placementIndex(ids: readonly string[], placement: Placement): number {
  if (placement === "top") return 0;
  if (placement === "bottom") return ids.length;
  if ("beforeId" in placement) return Math.max(0, ids.indexOf(placement.beforeId));
  return ids.indexOf(placement.afterId) + 1;
}

export function createCommands(store: BoardStore): Command[] {
  const listTool = defineCommand({
    name: "list",
    title: "List board tasks",
    description:
      "List tasks on the shared task board grouped by column, with optional filters. Always lists column and priority IDs.",
    input: z.object({
      column: z.string().optional().describe("Filter by column id or name."),
      project: z.string().optional().describe("Filter by Project id or name."),
      assignee: z
        .string()
        .optional()
        .describe('Filter by assignee: "me", "unassigned", "user", agent id, or name.'),
      label: z.string().optional().describe("Filter by label."),
      priority: z.string().optional().describe(`Filter by priority id or name, or "${NO_PRIORITY}".`),
      query: z.string().optional().describe("Case-insensitive text search."),
      includeDone: z
        .boolean()
        .optional()
        .describe("Include tasks in done columns (default true)."),
      includePaused: z
        .boolean()
        .optional()
        .describe("Include paused tasks (default false)."),
      includeArchived: z
        .boolean()
        .optional()
        .describe("Include archived tasks (default false)."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(500)
        .optional()
        .describe("Max tasks to return (default 100)."),
      offset: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe("Matching tasks to skip, from the previous result."),
    }),
    async execute(input, caller) {
        const includeDone = input.includeDone ?? true;
        const includePaused = input.includePaused ?? false;
        const includeArchived = input.includeArchived ?? false;
        const saved = store.snapshot();
        const tasks = saved.tasks.filter(
          (task) => (includeArchived || !task.archivedAt) && (includePaused || !task.pausedAt),
        );
        const board = { ...saved, tasks };
        const limit = input.limit ?? 100;

        const targetColumn = input.column ? resolveColumn(board, input.column) : null;
        const priorityFilter = input.priority ? resolveTaskPriority(board, input.priority) : null;
        const doneColumnIds = new Set(board.columns.filter((c) => c.done).map((c) => c.id));

        const projectQuery = input.project?.trim();
        const projectId = projectQuery ? matchProject(board, projectQuery).id : null;

        const assigneeFilter = input.assignee?.trim();
        const assigneeLower = assigneeFilter?.toLowerCase();
        const labelLower = input.label?.trim().toLowerCase();
        const queryLower = input.query?.trim().toLowerCase();

        const matchedByColumn = new Map<string, Task[]>();
        for (const col of board.columns) matchedByColumn.set(col.id, []);

        for (const task of board.tasks) {
          if (!includeDone && doneColumnIds.has(task.columnId)) continue;
          if (targetColumn && task.columnId !== targetColumn.id) continue;
          if (priorityFilter && task.priority !== priorityFilter) continue;

          if (projectId !== null && task.project?.id !== projectId) continue;

          if (assigneeFilter && assigneeLower) {
            if (assigneeLower === "me") {
              if (!isActor(task.assignee, caller.actor)) continue;
            } else if (assigneeLower === "unassigned") {
              if (task.assignee !== null) continue;
            } else if (assigneeLower === "user") {
              if (task.assignee?.kind !== "user") continue;
            } else {
              const matches =
                task.assignee?.agentId === assigneeFilter ||
                task.assignee?.name.trim().toLowerCase() === assigneeLower;
              if (!matches) continue;
            }
          }

          if (labelLower) {
            if (!task.labels.some((l) => l.toLowerCase() === labelLower)) continue;
          }

          if (queryLower) {
            const hay = [
              task.id,
              task.title,
              task.description,
              task.project?.name ?? "",
              task.assignee?.name ?? "",
              ...task.labels,
            ]
              .join("\n")
              .toLowerCase();
            if (!hay.includes(queryLower)) continue;
          }

          const bucket = matchedByColumn.get(task.columnId);
          if (bucket) bucket.push(task);
        }

        let total = 0;
        for (const tasks of matchedByColumn.values()) total += tasks.length;

        const lines: string[] = [formatColumnsHeader(board), formatPriorities(board)];
        if (total === 0) {
          lines.push("No matching tasks.");
          return { text: lines.join("\n"), data: { total, tasks: [] } };
        }

        const offset = input.offset ?? 0;
        const matches = [...matchedByColumn.values()].flat();
        const page = matches.slice(offset, offset + limit);
        const next = offset + page.length;
        if (page.length === total) {
          lines.push(`Tasks: ${total}`);
        } else if (page.length === 0) {
          lines.push(`No tasks at offset ${offset}; ${total} match.`);
        } else {
          const more = next < total ? ` More: repeat with --offset ${next}.` : "";
          lines.push(`Tasks ${offset + 1}-${next} of ${total}.${more}`);
        }

        const openOrder = page.some((task) => task.blockedBy.length > 0)
          ? openTaskOrder(board)
          : new Map<string, number>();
        for (const col of board.columns) {
          const tasks = page.filter((task) => task.columnId === col.id);
          if (tasks.length === 0) continue;
          const all = matchedByColumn.get(col.id)!.length;
          const count = tasks.length < all ? `${tasks.length} of ${all}` : String(all);
          lines.push("", `## ${col.name} (${col.id}) [${count}]`);
          for (const task of tasks) lines.push(formatTaskSummary(task, openOrder));
        }

        return { text: lines.join("\n"), data: { total, tasks: page } };
    },
  });

  const getTool = defineCommand({
    name: "get",
    title: "Get task details",
    description:
      "Fetch full details for one or more tasks: description, checklist item IDs, comments, blockers, what they block, and recent activity.",
    input: z.object({
      ids: z.array(z.string().min(1)).min(1).max(LIMITS.batch).describe('Task IDs to fetch (e.g. ["T-1"]).'),
    }),
    async execute(input) {
        const board = store.snapshot();
        const byId = new Map(board.tasks.map((t) => [t.id, t]));
        const missing = input.ids.filter((id) => !byId.has(id));
        if (missing.length > 0) {
          throw new BoardError(`Task${missing.length > 1 ? "s" : ""} not found: ${missing.join(", ")}`);
        }
        const uniqueIds = [...new Set(input.ids)];
        const tasks = uniqueIds.map((id) => byId.get(id)!);
        const blocking = new Map(uniqueIds.map((id) => [id, [] as Task[]]));
        for (const task of board.tasks) {
          for (const id of new Set(task.blockedBy)) blocking.get(id)?.push(task);
        }
        const text = tasks.map((task) =>
          formatTaskDetail(board, task, byId, blocking.get(task.id)!),
        ).join("\n\n---\n\n");
        return { text, data: { tasks } };
    },
  });

  const createTaskItemSchema = z.strictObject({
    title: titleSchema.describe("Task title."),
    description: z.string().max(LIMITS.description).optional().describe("Markdown description."),
    column: z.string().optional().describe("Column id or name (defaults to first column)."),
    priority: priorityInput.optional(),
    labels: z.array(labelSchema).max(LIMITS.labels).optional().describe("Task labels."),
    project: z
      .string()
      .nullable()
      .optional()
      .describe("Project id or name; omit for the one whose folder you are in, null for none."),
    assignee: z
      .string()
      .nullable()
      .optional()
      .describe('"me", "user", an agent id, or null.'),
    dueDate: dueDateSchema.nullable().optional().describe("Due date as YYYY-MM-DD, or null."),
    blockedBy: z
      .array(z.string().min(1))
      .max(LIMITS.blockers)
      .optional()
      .describe("Blocker task IDs."),
    checklist: z
      .array(checklistTextSchema)
      .max(LIMITS.checklist)
      .optional()
      .describe("Initial checklist item texts."),
    ...positionFields,
  });

  const createTool = defineCommand({
    name: "create",
    title: "Create tasks",
    description: `Create up to ${LIMITS.batch} tasks, all or none, on the shared board. Returns the new task IDs.`,
    input: z.object({
      tasks: z.array(createTaskItemSchema).min(1).max(LIMITS.batch).describe("Tasks to create."),
    }),
    async execute(input, caller) {
        const result = await store.applyMany((board) => {
          // Order of each touched column as this batch fills it, for numeric positions.
          const columnIds = new Map<string, string[]>();
          const here = projectAt(board, caller.cwd);
          return input.tasks.map((item, index): BoardOpInput => {
            const { project, assignee = null } = item;
            const column =
              item.column === undefined ? board.columns[0]! : resolveColumn(board, item.column);
            const ids = columnIds.get(column.id) ?? columnTasks(board, column.id).map((t) => t.id);
            const placement = resolvePlacement(ids, item);
            ids.splice(placementIndex(ids, placement), 0, `T-${board.nextTaskNumber + index}`);
            columnIds.set(column.id, ids);
            return {
              type: "task.create",
              fields: {
                title: item.title,
                description: item.description,
                priority:
                  item.priority === undefined
                    ? undefined
                    : resolveTaskPriority(board, item.priority),
                labels: item.labels,
                dueDate: item.dueDate,
                blockedBy: item.blockedBy,
                project:
                  project === undefined
                    ? here
                    : project === null
                      ? null
                      : taskProject(matchProject(board, project)),
                assignee: resolveAssignee(board, assignee, caller),
              },
              checklist: item.checklist,
              columnId: column.id,
              placement,
            };
          });
        }, caller.actor, { signal: caller.signal });
        const created = result.taskIds.map((id) => {
          const task = result.board.tasks.find((t) => t.id === id);
          const col = task ? result.board.columns.find((c) => c.id === task.columnId) : null;
          return task ? `${id} "${task.title}" (${col?.id ?? task.columnId})` : id;
        });
        const text = `Created ${created.length} task${created.length === 1 ? "" : "s"}:\n${created.map((s) => `- ${s}`).join("\n")}`;
        return { text, data: { taskIds: result.taskIds } };
    },
  });

  const updateTool = defineCommand({
    name: "update",
    title: "Update a task",
    description:
      "Update fields on an existing task. Prefer the add and remove fields for labels and blockers: they keep changes others make. Pass null to clear project, assignee, or dueDate.",
    input: z.object({
      id: z.string().min(1).describe("Task ID."),
      title: titleSchema.optional().describe("New title."),
      description: z.string().max(LIMITS.description).optional().describe("New description."),
      priority: priorityInput.optional(),
      labels: z.array(labelSchema).max(LIMITS.labels).optional().describe("Replace all labels."),
      addLabels: z.array(labelSchema).optional().describe("Labels to add."),
      removeLabels: z.array(z.string().trim().min(1)).optional().describe("Labels to remove."),
      project: z
        .string()
        .nullable()
        .optional()
        .describe("Project id or name, or null to clear."),
      assignee: z
        .string()
        .nullable()
        .optional()
        .describe('"me", "user", an agent id, or null to unassign.'),
      dueDate: dueDateSchema.nullable().optional().describe("YYYY-MM-DD, or null to clear."),
      blockedBy: z
        .array(z.string().min(1))
        .max(LIMITS.blockers)
        .optional()
        .describe("Replace all blocker task IDs."),
      addBlockers: z.array(z.string().min(1)).optional().describe("Blocker task IDs to add."),
      removeBlockers: z.array(z.string().min(1)).optional().describe("Blocker task IDs to remove."),
    }),
    async execute(input, caller) {
        const { title, description, dueDate, labels, blockedBy } = input;
        await store.applyMany(
          (board) => [{
            type: "task.update",
            taskId: input.id,
            fields: {
              title,
              description,
              dueDate,
              labels,
              blockedBy,
              priority:
                input.priority === undefined
                  ? undefined
                  : resolveTaskPriority(board, input.priority),
              project:
                typeof input.project === "string"
                  ? taskProject(matchProject(board, input.project))
                  : input.project,
              assignee:
                input.assignee === undefined
                  ? undefined
                  : resolveAssignee(board, input.assignee, caller),
            },
            addLabels: input.addLabels,
            removeLabels: input.removeLabels,
            addBlockers: input.addBlockers,
            removeBlockers: input.removeBlockers,
          }],
          caller.actor,
          { signal: caller.signal },
        );
        return `Updated ${input.id}.`;
    },
  });

  const moveTool = defineCommand({
    name: "move",
    title: "Move tasks",
    description:
      "Move tasks to a column, or reorder them within it. Several tasks keep their given order. Default place: bottom. Set at most one of position, index, beforeId, afterId.",
    input: z.object({
      ids: z.array(z.string().min(1)).min(1).max(LIMITS.batch).describe("Task IDs to move, in desired order."),
      column: z.string().min(1).describe("Target column id or name."),
      ...positionFields,
    }),
    async execute(input, caller) {
        const group = new Set(input.ids);
        const ids = [...group];
        const result = await store.applyMany((board) => {
          const column = resolveColumn(board, input.column);
          const others = columnTasks(board, column.id)
            .map((t) => t.id)
            .filter((id) => !group.has(id));
          const first = resolvePlacement(others, input);
          // The rest follow the first, so the group keeps its order.
          return ids.map((taskId, index) => ({
            type: "task.move",
            taskId,
            columnId: column.id,
            placement: index === 0 ? first : { afterId: ids[index - 1]! },
          }));
        }, caller.actor, { signal: caller.signal });
        const column = resolveColumn(result.board, input.column);
        return `Moved ${ids.join(", ")} to ${column.name} (${column.id}).`;
    },
  });

  const commentTool = defineCommand({
    name: "comment",
    title: "Comment on a task",
    description: "Add a comment to a task, or delete one. Set exactly one of body and deleteId.",
    input: z.object({
      id: z.string().min(1).describe("Task ID."),
      body: z.string().trim().min(1).max(LIMITS.comment).optional().describe("Markdown to add."),
      deleteId: z.string().min(1).optional().describe("ID of the comment to delete."),
    }),
    async execute({ id, body, deleteId }, caller) {
        if ((body === undefined) === (deleteId === undefined)) {
          throw new BoardError("Set exactly one of body and deleteId");
        }
        const actor = caller.actor;
        const options = { signal: caller.signal };
        if (deleteId !== undefined) {
          const op = { type: "comment.delete", taskId: id, commentId: deleteId } as const;
          await store.apply(op, actor, options);
          return `Deleted comment ${deleteId} from ${id}.`;
        }
        const op = { type: "comment.add", taskId: id, body: body! } as const;
        const { board } = await store.apply(op, actor, options);
        const comment = board.tasks.find((task) => task.id === id)!.comments.at(-1)!;
        return `Added comment ${comment.id} to ${id}.`;
    },
  });

  const checklistTool = defineCommand({
    name: "checklist",
    title: "Edit task checklist",
    description:
      "Modify a task's checklist in one atomic step: edit, check, uncheck, remove by item id, or add new items.",
    input: z.object({
      id: z.string().min(1).describe("Task ID."),
      add: z
        .array(checklistTextSchema)
        .max(LIMITS.checklist)
        .optional()
        .describe("New checklist item texts to append."),
      check: z.array(z.string().min(1)).optional().describe("Checklist item IDs to mark done."),
      uncheck: z.array(z.string().min(1)).optional().describe("Checklist item IDs to mark not done."),
      remove: z.array(z.string().min(1)).optional().describe("Checklist item IDs to delete."),
      edit: z
        .array(
          z.strictObject({
            id: z.string().min(1).describe("Checklist item ID."),
            text: checklistTextSchema.describe("Updated item text."),
          }),
        )
        .optional()
        .describe("Checklist items to rename."),
    }),
    async execute(input, caller) {
        const actor = caller.actor;
        const ops: BoardOpInput[] = [];
        for (const item of input.edit ?? []) {
          ops.push({ type: "checklist.update", taskId: input.id, itemId: item.id, text: item.text });
        }
        for (const itemId of input.check ?? []) {
          ops.push({ type: "checklist.update", taskId: input.id, itemId, done: true });
        }
        for (const itemId of input.uncheck ?? []) {
          ops.push({ type: "checklist.update", taskId: input.id, itemId, done: false });
        }
        for (const itemId of input.remove ?? []) {
          ops.push({ type: "checklist.remove", taskId: input.id, itemId });
        }
        for (const text of input.add ?? []) {
          ops.push({ type: "checklist.add", taskId: input.id, text });
        }
        if (ops.length === 0) {
          throw new BoardError("No checklist changes specified");
        }

        const result = await store.applyMany(ops, actor, { signal: caller.signal });
        const task = result.board.tasks.find((t) => t.id === input.id);
        if (!task || task.checklist.length === 0) {
          return `Updated checklist on ${input.id}: (empty)`;
        }
        const items = task.checklist.map((c) => `- [${c.done ? "x" : " "}] (${c.id}) ${c.text}`);
        return `Updated checklist on ${input.id}:\n${items.join("\n")}`;
    },
  });

  const pauseTool = defineCommand({
    name: "pause",
    title: "Pause or resume tasks",
    description:
      'Pause tasks ("save for later") so they are dimmed and excluded from active open counts and default lists, or resume them.',
    input: z.object({
      ids: z.array(z.string().min(1)).min(1).max(LIMITS.batch).describe("Task IDs."),
      action: z
        .enum(["pause", "resume"])
        .default("pause")
        .describe('"pause" (default) or "resume".'),
    }),
    async execute(input, caller) {
        const actor = caller.actor;
        const pause = input.action === "pause";
        const opType = pause ? "task.pause" : "task.resume";
        const { taskIds } = await store.apply({ type: opType, taskIds: input.ids }, actor, {
          signal: caller.signal,
        });
        const requested = [...new Set(input.ids)];
        const changed = new Set(taskIds);
        const unchanged = requested.filter((id) => !changed.has(id));
        const lines: string[] = [];
        if (taskIds.length > 0) lines.push(`${pause ? "Paused" : "Resumed"}: ${taskIds.join(", ")}.`);
        if (unchanged.length > 0) {
          lines.push(`Already ${pause ? "paused" : "active"}: ${unchanged.join(", ")}.`);
        }
        return lines.join("\n");
    },
  });

  const archiveTool = defineCommand({
    name: "archive",
    title: "Archive, restore, or delete tasks",
    description:
      'Archive, restore, or permanently delete tasks. Prefer "archive"; "delete" is permanent and cannot be undone.',
    input: z.object({
      ids: z.array(z.string().min(1)).min(1).max(LIMITS.batch).describe("Task IDs."),
      action: z
        .enum(["archive", "restore", "delete"])
        .describe('"archive" (preferred), "restore", or "delete" (permanent).'),
    }),
    async execute(input, caller) {
        const actor = caller.actor;
        const opType =
          input.action === "archive"
            ? "task.archive"
            : input.action === "restore"
              ? "task.restore"
              : "task.delete";
        const { taskIds } = await store.apply({ type: opType, taskIds: input.ids }, actor, {
          signal: caller.signal,
        });
        const requested = [...new Set(input.ids)];
        if (input.action === "delete") return `Deleted: ${requested.join(", ")}.`;

        const changed = new Set(taskIds);
        const unchanged = requested.filter((id) => !changed.has(id));
        const archive = input.action === "archive";
        const lines: string[] = [];
        if (taskIds.length > 0) lines.push(`${archive ? "Archived" : "Restored"}: ${taskIds.join(", ")}.`);
        if (unchanged.length > 0) {
          lines.push(`Already ${archive ? "archived" : "active"}: ${unchanged.join(", ")}.`);
        }
        return lines.join("\n");
    },
  });

  const columnsTool = defineCommand({
    name: "columns",
    title: "Manage board columns",
    description: "Create, update, reorder, or delete columns on the task board.",
    input: z.object({
      action: z.enum(["list", "create", "update", "move", "delete"]).default("list").describe("Column operation."),
      column: z.string().optional().describe("Target column id or name (for update/move/delete)."),
      name: columnNameSchema.optional().describe("Column name (required for create; optional for update)."),
      tone: toneSchema.optional().describe(`Color: one of ${TONES.join(", ")}.`),
      done: z.boolean().optional().describe("Whether tasks in this column count as completed."),
      wipLimit: z
        .number()
        .int()
        .positive()
        .nullable()
        .optional()
        .describe("Soft WIP limit, or null to clear."),
      index: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe("Zero-based position (optional for create; required for move)."),
      moveTasksTo: z
        .string()
        .optional()
        .describe("Target column id or name when deleting a non-empty column."),
    }),
    async execute(input, caller) {
        const actor = caller.actor;
        const board = store.snapshot();
        if (input.action === "list") {
          return { text: formatColumnsHeader(board), data: { columns: board.columns } };
        }
        let op: BoardOpInput;

        switch (input.action) {
          case "create": {
            if (!input.name) throw new BoardError("name is required to create a column");
            op = {
              type: "column.create",
              name: input.name,
              ...(input.tone !== undefined ? { tone: input.tone } : {}),
              ...(input.done !== undefined ? { done: input.done } : {}),
              ...(input.wipLimit !== undefined ? { wipLimit: input.wipLimit } : {}),
              ...(input.index !== undefined ? { index: input.index } : {}),
            };
            break;
          }
          case "update": {
            if (!input.column) throw new BoardError("column is required to update a column");
            const col = resolveColumn(board, input.column);
            if (
              input.name === undefined &&
              input.tone === undefined &&
              input.done === undefined &&
              input.wipLimit === undefined
            ) {
              throw new BoardError("No column fields to update");
            }
            op = {
              type: "column.update",
              columnId: col.id,
              ...(input.name !== undefined ? { name: input.name } : {}),
              ...(input.tone !== undefined ? { tone: input.tone } : {}),
              ...(input.done !== undefined ? { done: input.done } : {}),
              ...(input.wipLimit !== undefined ? { wipLimit: input.wipLimit } : {}),
            };
            break;
          }
          case "move": {
            if (!input.column) throw new BoardError("column is required to move a column");
            if (input.index === undefined) {
              throw new BoardError("index is required to move a column");
            }
            const col = resolveColumn(board, input.column);
            op = { type: "column.move", columnId: col.id, index: input.index };
            break;
          }
          case "delete": {
            if (!input.column) throw new BoardError("column is required to delete a column");
            const col = resolveColumn(board, input.column);
            const target = input.moveTasksTo ? resolveColumn(board, input.moveTasksTo) : undefined;
            op = {
              type: "column.delete",
              columnId: col.id,
              ...(target ? { moveTasksTo: target.id } : {}),
            };
            break;
          }
        }

        const result = await store.apply(op, actor, { signal: caller.signal });
        return `Column ${input.action} succeeded.\n${formatColumnsHeader(result.board)}`;
    },
  });

  const prioritiesTool = defineCommand({
    name: "priorities",
    title: "Manage board priorities",
    description:
      "Create, update, reorder, or delete the priorities tasks can have. To set a task's priority, use omatask update.",
    input: z.object({
      action: z.enum(["list", "create", "update", "move", "delete"]).default("list").describe("Priority operation."),
      priority: z
        .string()
        .optional()
        .describe("Target priority id or name (for update/move/delete)."),
      name: priorityNameSchema
        .optional()
        .describe("Priority name (required for create; optional for update)."),
      tone: toneSchema.optional().describe(`Color: one of ${TONES.join(", ")}.`),
      index: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe("Zero-based position, highest priority first (optional for create; required for move)."),
      moveTasksTo: z
        .string()
        .optional()
        .describe(`Priority id or name, or "${NO_PRIORITY}", for the tasks of a deleted priority.`),
    }),
    async execute(input, caller) {
        const board = store.snapshot();
        const { action, name, tone, index } = input;
        if (action === "list") {
          return { text: formatPriorities(board), data: { priorities: board.priorities } };
        }
        let op: BoardOpInput;
        if (action === "create") {
          if (!name) throw new BoardError("name is required to create a priority");
          op = { type: "priority.create", name, tone, index };
        } else {
          if (!input.priority) throw new BoardError(`priority is required to ${action} a priority`);
          const priorityId = resolvePriority(board, input.priority).id;
          if (action === "update") {
            if (name === undefined && tone === undefined) {
              throw new BoardError("No priority fields to update");
            }
            op = { type: "priority.update", priorityId, name, tone };
          } else if (action === "move") {
            if (index === undefined) throw new BoardError("index is required to move a priority");
            op = { type: "priority.move", priorityId, index };
          } else {
            const moveTasksTo =
              input.moveTasksTo === undefined
                ? undefined
                : resolveTaskPriority(board, input.moveTasksTo);
            op = { type: "priority.delete", priorityId, moveTasksTo };
          }
        }
        const result = await store.apply(op, caller.actor, { signal: caller.signal });
        return `Priority ${action} succeeded.\n${formatPriorities(result.board)}`;
    },
  });

  const projectsTool = defineCommand({
    name: "projects",
    title: "Manage projects",
    description:
      "List, create, update, or delete the projects tasks can belong to. Tasks created from inside a project's folder get that project.",
    input: z.object({
      action: z
        .enum(["list", "create", "update", "delete"])
        .default("list")
        .describe("Project operation. Deleting keeps the tasks, without a project."),
      project: z.string().optional().describe("Target project id or name (for update/delete)."),
      name: z.string().trim().min(1).max(LIMITS.projectName).optional().describe("Project name."),
      path: z
        .string()
        .nullable()
        .optional()
        .describe("The project's folder, or null for none. Relative paths start at the current folder."),
    }),
    async execute({ action, project, name, path }, caller) {
      const folder = typeof path === "string" ? resolvePath(caller.cwd, path) : path;
      if (action === "list") {
        const board = store.snapshot();
        return { text: formatProjects(board), data: { projects: board.projects } };
      }
      const result = await store.applyMany(
        (board) => {
          if (action === "create") {
            if (!name) throw new BoardError("name is required to create a project");
            return [{ type: "project.create", name, path: folder }];
          }
          if (!project) throw new BoardError(`project is required to ${action} a project`);
          const projectId = matchProject(board, project).id;
          if (action === "delete") return [{ type: "project.delete", projectId }];
          return [{ type: "project.update", projectId, name, path: folder }];
        },
        caller.actor,
        { signal: caller.signal },
      );
      return {
        text: `Project ${action} succeeded.\n${formatProjects(result.board)}`,
        data: { projectId: result.projectId },
      };
    },
  });

  const notesReadTool = defineCommand({
    name: "notes-read",
    title: "Read notes",
    description:
      "Read the notes kept on the board. Without ids, lists them newest first with a preview. With ids, returns their full text.",
    input: z.object({
      ids: z
        .array(z.string().min(1))
        .min(1)
        .max(LIMITS.batch)
        .optional()
        .describe('Note IDs to read in full (e.g. ["N-1"]).'),
      query: z.string().optional().describe("Case-insensitive text search, when listing."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(LIMITS.notes)
        .optional()
        .describe("Max notes to list (default 100)."),
      offset: z.number().int().nonnegative().optional().describe("Matching notes to skip."),
    }),
    async execute(input, caller) {
        const { notes } = store.snapshot();
        if (input.ids) {
          const byId = new Map(notes.map((note) => [note.id, note]));
          const missing = input.ids.filter((id) => !byId.has(id));
          if (missing.length > 0) {
            throw new BoardError(`Note${missing.length > 1 ? "s" : ""} not found: ${missing.join(", ")}`);
          }
          const found = [...new Set(input.ids)].map((id) => byId.get(id)!);
          return {
            text: found.map(formatNoteDetail).join("\n\n---\n\n"),
            data: { notes: found },
          };
        }
        const needle = input.query?.trim().toLowerCase();
        const matches = notes
          .filter(
            (note) =>
              !needle || `${note.id}\n${note.title}\n${note.body}`.toLowerCase().includes(needle),
          )
          .reverse();
        if (matches.length === 0) return { text: "No matching notes.", data: { total: 0, notes: [] } };
        const offset = input.offset ?? 0;
        const page = matches.slice(offset, offset + (input.limit ?? 100));
        const next = offset + page.length;
        const more = next < matches.length ? ` More: repeat with --offset ${next}.` : "";
        const lines = [`Notes: ${page.length} of ${matches.length}.${more}`, ...page.map(formatNoteSummary)];
        return { text: lines.join("\n"), data: { total: matches.length, notes: page } };
    },
  });

  const notesWriteTool = defineCommand({
    name: "notes-write",
    title: "Create, edit, or delete a note",
    description:
      "Create, edit, or delete a note. Prefer append, which keeps what others write. Replacing the text needs ifUpdatedAt. Delete is permanent: use it only when asked.",
    input: z.object({
      action: z.enum(["create", "update", "delete"]).describe("Note operation."),
      id: z.string().min(1).optional().describe("Note ID (for update and delete)."),
      title: z.string().trim().max(LIMITS.noteTitle).optional().describe("Title."),
      body: z.string().max(LIMITS.noteBody).optional().describe("Full plain text."),
      append: z
        .string()
        .min(1)
        .max(LIMITS.noteBody)
        .optional()
        .describe("Text to add on a new line at the end (update only)."),
      ifUpdatedAt: z
        .string()
        .optional()
        .describe(
          'The "Updated" time from "omatask notes-read". Required to replace the text of a note.',
        ),
    }),
    async execute(input, caller) {
        const { action, id, title, body, append, ifUpdatedAt } = input;
        let op: BoardOpInput;
        if (action === "create") {
          if (append !== undefined) throw new BoardError("Use body, not append, to create a note");
          if (!title && !body?.trim()) throw new BoardError("A new note needs a title or body");
          op = { type: "note.create", title, body };
        } else {
          if (!id) throw new BoardError(`id is required to ${action} a note`);
          if (action === "delete") {
            op = { type: "note.delete", noteId: id };
          } else {
            if (body !== undefined && append !== undefined) {
              throw new BoardError("Use only one of body and append");
            }
            if (body !== undefined && ifUpdatedAt === undefined) {
              throw new BoardError(
                "ifUpdatedAt is required to replace the text. Read the note first, or use append.",
              );
            }
            const expect = ifUpdatedAt === undefined ? undefined : { updatedAt: ifUpdatedAt };
            op = { type: "note.update", noteId: id, title, body, append, expect };
          }
        }
        const result = await store.apply(op, caller.actor, { signal: caller.signal });
        const verb = { create: "Created", update: "Updated", delete: "Deleted" }[action];
        return { text: `${verb} note ${result.noteId}.`, data: { noteId: result.noteId } };
    },
  });

  return [
    listTool,
    getTool,
    createTool,
    updateTool,
    moveTool,
    commentTool,
    checklistTool,
    pauseTool,
    archiveTool,
    columnsTool,
    prioritiesTool,
    projectsTool,
    notesReadTool,
    notesWriteTool,
  ];
}
