import { z } from "zod";
import { actorSchema, LIMITS, projectSchema, toneSchema } from "./model";
import { isProjectPath, normalizeProjectPath } from "./paths";

/** `Date` reads years below 100 as 19xx, and no task is due before computers kept time. */
const FIRST_DUE_DATE = "1970-01-01";

/** A real date from `FIRST_DUE_DATE` on. */
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < FIRST_DUE_DATE) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export const dueDateSchema = z.string().refine(isCalendarDate, "Use a real date as YYYY-MM-DD");
export const titleSchema = z.string().trim().min(1).max(LIMITS.title);
const labelSchema = z.string().trim().min(1).max(LIMITS.label);
const columnNameSchema = z.string().trim().min(1).max(LIMITS.columnName);
const priorityNameSchema = z.string().trim().min(1).max(LIMITS.priorityName);
const projectNameSchema = z.string().trim().min(1).max(LIMITS.projectName);
const projectPathSchema = z
  .string()
  .max(LIMITS.projectPath)
  .refine(isProjectPath, "Use a valid absolute path")
  .transform(normalizeProjectPath);
const checklistTextSchema = z.string().trim().min(1).max(LIMITS.checklistText);

/**
 * Where a task lands in its column. An anchor (`beforeId`/`afterId`) names a task in that column, so
 * concurrent edits elsewhere cannot shift the target.
 */
const placementSchema = z.union([
  z.literal("top"),
  z.literal("bottom"),
  z.object({ beforeId: z.string() }),
  z.object({ afterId: z.string() }),
]);
export type Placement = z.infer<typeof placementSchema>;

const taskFieldsSchema = z.object({
  title: titleSchema,
  description: z.string().max(LIMITS.description),
  /** ID of one of the board's priorities, or `NO_PRIORITY`. */
  priority: z.string(),
  labels: z.array(labelSchema).max(LIMITS.labels),
  project: projectSchema.nullable(),
  assignee: actorSchema.nullable(),
  dueDate: dueDateSchema.nullable(),
  blockedBy: z.array(z.string()).max(LIMITS.blockers),
});
export type TaskFields = z.infer<typeof taskFieldsSchema>;

/** Not trimmed: a note is saved while it is typed. */
const noteTitleSchema = z.string().max(LIMITS.noteTitle);
const noteBodySchema = z.string().max(LIMITS.noteBody);

export const boardOpSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("task.create"),
    fields: taskFieldsSchema.partial().required({ title: true }),
    checklist: z.array(checklistTextSchema).max(LIMITS.checklist).optional(),
    /** Defaults to the first column. */
    columnId: z.string().optional(),
    /** Defaults to "bottom". */
    placement: placementSchema.optional(),
  }),
  z.object({
    type: z.literal("task.update"),
    taskId: z.string(),
    fields: taskFieldsSchema.partial().optional(),
    /** Changes to a list that leave concurrent changes to it alone. */
    addLabels: z.array(labelSchema).optional(),
    removeLabels: z.array(z.string()).optional(),
    addBlockers: z.array(z.string()).optional(),
    removeBlockers: z.array(z.string()).optional(),
    /** Refuses the update when the text is no longer what the editor started from. */
    expect: z.object({ title: z.string(), description: z.string() }).partial().optional(),
  }),
  z.object({
    type: z.literal("task.move"),
    taskId: z.string(),
    /** Defaults to the column the task is in when the op is applied. */
    columnId: z.string().optional(),
    placement: placementSchema.optional(),
  }),
  z.object({ type: z.literal("task.pause"), taskIds: z.array(z.string()).min(1) }),
  z.object({ type: z.literal("task.resume"), taskIds: z.array(z.string()).min(1) }),
  z.object({ type: z.literal("task.archive"), taskIds: z.array(z.string()).min(1) }),
  z.object({ type: z.literal("task.restore"), taskIds: z.array(z.string()).min(1) }),
  z.object({ type: z.literal("task.delete"), taskIds: z.array(z.string()).min(1) }),
  z.object({
    type: z.literal("comment.add"),
    taskId: z.string(),
    body: z.string().trim().min(1).max(LIMITS.comment),
  }),
  z.object({ type: z.literal("comment.delete"), taskId: z.string(), commentId: z.string() }),
  z.object({ type: z.literal("checklist.add"), taskId: z.string(), text: checklistTextSchema }),
  z.object({
    type: z.literal("checklist.update"),
    taskId: z.string(),
    itemId: z.string(),
    text: checklistTextSchema.optional(),
    done: z.boolean().optional(),
    /** Refuses the update when the text is no longer this. */
    expectText: z.string().optional(),
  }),
  z.object({ type: z.literal("checklist.remove"), taskId: z.string(), itemId: z.string() }),
  z.object({
    type: z.literal("column.create"),
    name: columnNameSchema,
    tone: toneSchema.optional(),
    done: z.boolean().optional(),
    wipLimit: z.number().int().positive().nullable().optional(),
    /** Zero-based. Defaults to the end. */
    index: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal("column.update"),
    columnId: z.string(),
    name: columnNameSchema.optional(),
    tone: toneSchema.optional(),
    done: z.boolean().optional(),
    wipLimit: z.number().int().positive().nullable().optional(),
  }),
  z.object({
    type: z.literal("column.move"),
    columnId: z.string(),
    index: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal("column.delete"),
    columnId: z.string(),
    /** Required when the column still holds tasks, archived ones included. */
    moveTasksTo: z.string().optional(),
  }),
  z.object({
    type: z.literal("priority.create"),
    name: priorityNameSchema,
    tone: toneSchema.optional(),
    /** Zero-based, most important first. Defaults to the end. */
    index: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal("priority.update"),
    priorityId: z.string(),
    name: priorityNameSchema.optional(),
    tone: toneSchema.optional(),
  }),
  z.object({
    type: z.literal("priority.move"),
    priorityId: z.string(),
    index: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal("priority.delete"),
    priorityId: z.string(),
    /** A priority ID or `NO_PRIORITY`. Required when tasks use the priority, archived ones included. */
    moveTasksTo: z.string().optional(),
  }),
  z.object({
    type: z.literal("project.create"),
    name: projectNameSchema,
    path: projectPathSchema.nullable().optional(),
  }),
  z.object({
    type: z.literal("project.update"),
    projectId: z.string(),
    /** Also changes the name on the project's tasks. */
    name: projectNameSchema.optional(),
    path: projectPathSchema.nullable().optional(),
  }),
  /** Its tasks stay, without a project. */
  z.object({ type: z.literal("project.delete"), projectId: z.string() }),
  z.object({
    type: z.literal("note.create"),
    title: noteTitleSchema.optional(),
    body: noteBodySchema.optional(),
  }),
  z.object({
    type: z.literal("note.update"),
    noteId: z.string(),
    title: noteTitleSchema.optional(),
    body: noteBodySchema.optional(),
    /** Added on a new line after the text, leaving what is there alone. */
    append: z.string().min(1).max(LIMITS.noteBody).optional(),
    /** Refuses the update when the note is no longer what the writer started from. */
    expect: z.object({ title: z.string(), body: z.string(), updatedAt: z.string() }).partial().optional(),
  }),
  z.object({ type: z.literal("note.delete"), noteId: z.string() }),
  /** Does nothing when the notice is no longer `text`. */
  z.object({ type: z.literal("notice.dismiss"), text: z.string() }),
]);
export type BoardOp = z.infer<typeof boardOpSchema>;
export type BoardOpInput = z.input<typeof boardOpSchema>;
