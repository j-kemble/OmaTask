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
  const tasks = board.tasks.filter((task) => !task.archivedAt);
  const open = tasks.filter((task) => !task.completedAt);
  return {
    revision: board.revision,
    open: open.length,
    overdue: open.filter((task) => task.dueDate !== null && task.dueDate < today).length,
    dueToday: open.filter((task) => task.dueDate === today).length,
    columns: board.columns.map(({ id, name, tone, done }) => ({
      id,
      name,
      tone,
      done,
      count: tasks.filter((task) => task.columnId === id).length,
    })),
  };
}
