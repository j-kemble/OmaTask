import type { Board, Tone } from "./model";

export interface Summary {
  revision: number;
  open: number;
  overdue: number;
  dueToday: number;
  columns: { id: string; name: string; tone: Tone; done: boolean; count: number }[];
}

/** The date where the user is, as `YYYY-MM-DD`. */
export function localDate(now = new Date()): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

export function summarize(board: Board, today: string): Summary {
  const columnCounts = new Map<string, number>();
  let open = 0;
  let overdue = 0;
  let dueToday = 0;
  for (const task of board.tasks) {
    if (task.archivedAt || task.pausedAt) continue;
    columnCounts.set(task.columnId, (columnCounts.get(task.columnId) ?? 0) + 1);
    if (task.completedAt) continue;
    open += 1;
    if (task.dueDate === today) dueToday += 1;
    else if (task.dueDate !== null && task.dueDate < today) overdue += 1;
  }
  return {
    revision: board.revision,
    open,
    overdue,
    dueToday,
    columns: board.columns.map(({ id, name, tone, done }) => ({
      id,
      name,
      tone,
      done,
      count: columnCounts.get(id) ?? 0,
    })),
  };
}
