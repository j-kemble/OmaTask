import { z } from "zod";
import type { Note, Task } from "./model";

/** One run of the service, from loading the board file on. */
export interface Session {
  id: string;
  loadedRevision: number;
}

/**
 * True when someone who saw `revision` in session `sessionId` saw more than `session` started with:
 * an older copy of the board was restored in between, so its task IDs can name other tasks.
 */
export function wasRolledBack(sessionId: string, revision: number, session: Session): boolean {
  return sessionId !== session.id && revision > session.loadedRevision;
}

/** Where a change was first sent from. A retry repeats it, so that no change is made twice. */
export const originSchema = z.object({
  /** Then in the board's `applied`. Sending the same ID again does not apply the op again. */
  mutationId: z.string().min(1).max(100),
  boardId: z.string(),
  sessionId: z.string(),
  /** The last revision the client had received. */
  since: z.number(),
  /** `createdAt` by ID of the tasks and notes the op names. The ID alone can name another task after a restore. */
  targets: z.record(z.string(), z.string()),
});
export type Origin = z.infer<typeof originSchema>;

/** True when an ID in `targets` belongs to a different task or note among `items`. */
export function namesOtherTask(
  targets: Origin["targets"],
  items: readonly Pick<Task | Note, "id" | "createdAt">[],
): boolean {
  return items.some(({ id, createdAt }) => Object.hasOwn(targets, id) && targets[id] !== createdAt);
}
