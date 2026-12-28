/** Copies the board of the Paseo plugin, once, when this service has no board yet. */
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { type Board, type BoardProject, boardSchema, createDefaultBoard, LIMITS } from "./model";
import { FILE_MODE, isProjectPath, normalizeProjectPath } from "./paths";
import { type FirstBoard, repair } from "./store";

const importRecordSchema = z.object({
  from: z.string(),
  at: z.string(),
  tasks: z.number(),
  notes: z.number(),
  /** Why nothing was imported, if so. */
  error: z.string().nullable(),
});
export type ImportRecord = z.infer<typeof importRecordSchema>;

const recordFile = (dataDir: string) => path.join(dataDir, "import.json");

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

export async function readImportRecord(dataDir: string): Promise<ImportRecord | null> {
  try {
    return importRecordSchema.parse(JSON.parse(await fs.readFile(recordFile(dataDir), "utf8")));
  } catch {
    return null;
  }
}

const paseoProjectsSchema = z.array(
  z.object({
    projectId: z.string(),
    rootPath: z.string(),
    displayName: z.string(),
    customName: z.string().nullish(),
    archivedAt: z.string().nullish(),
  }),
);

/** Adds folders to the board's projects, and the projects that no task has yet. */
async function withPaseoProjects(board: Board, source: string): Promise<Board> {
  const paseoHome = path.resolve(path.dirname(source), "..", "..");
  let listed: z.infer<typeof paseoProjectsSchema>;
  try {
    const raw = await fs.readFile(path.join(paseoHome, "projects", "projects.json"), "utf8");
    listed = paseoProjectsSchema.parse(JSON.parse(raw));
  } catch {
    return board; // The tasks still name their projects.
  }
  const projects = new Map(board.projects.map((project) => [project.id, project]));
  for (const { projectId, rootPath, displayName, customName, archivedAt } of listed) {
    const known = projects.get(projectId);
    const others = [...projects.values()].filter((other) => other.id !== projectId);
    const normalized = isProjectPath(rootPath) ? normalizeProjectPath(rootPath) : null;
    const temporary = normalized !== null &&
      (normalized === paseoHome || normalized.startsWith(`${paseoHome}${path.sep}`));
    const folder = !temporary && normalized !== null && !others.some(
      (other) => isProjectPath(other.path) && normalizeProjectPath(other.path) === normalized,
    ) ? normalized : null;
    const name = (customName?.trim() || displayName.trim()).slice(0, LIMITS.projectName);
    if (known) {
      projects.set(projectId, { ...known, path: folder });
      continue;
    }
    const sameName = others.some((other) => other.name.toLowerCase() === name.toLowerCase());
    if (archivedAt || temporary || !name || sameName || projects.size >= LIMITS.projects) continue;
    projects.set(projectId, { id: projectId, name, path: folder } satisfies BoardProject);
  }
  return { ...board, projects: [...projects.values()] };
}

/** Reads `source` without changing it. Null when it is missing or was dealt with before. */
export async function importBoard(
  source: string | null,
  dataDir: string,
  now: () => string = () => new Date().toISOString(),
): Promise<FirstBoard | null> {
  if (source === null) return null;
  const recorded = await fs.stat(recordFile(dataDir)).then(
    () => true,
    () => false,
  );
  if (recorded) return null;

  let raw: string;
  try {
    raw = await fs.readFile(source, "utf8");
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }

  const record = (reason: string | null) => async (board: Board, error?: string) => {
    const entry: ImportRecord = {
      from: source,
      at: now(),
      tasks: board.tasks.length,
      notes: board.notes.length,
      error: error ?? reason,
    };
    await fs.writeFile(recordFile(dataDir), `${JSON.stringify(entry, null, 2)}\n`, {
      mode: FILE_MODE,
    });
  };

  try {
    const parsed: unknown = JSON.parse(raw);
    // The mutation receipts describe changes sent to the source board.
    const sourceBoard = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? { ...parsed, applied: [], forgotten: 0 }
      : parsed;
    const repaired = repair(boardSchema.parse(sourceBoard));
    if ("reason" in repaired) throw new Error(repaired.reason);
    const projects = repaired.board.projects.map((project) =>
      isProjectPath(project.path) ? project : { ...project, path: null },
    );
    const board = await withPaseoProjects({ ...repaired.board, projects }, source);
    const count = `${board.tasks.length} tasks and ${board.notes.length} notes`;
    return {
      board: {
        ...board,
        notice: `Imported ${count} from the Task View plugin in Paseo. The two boards are separate from now on.`,
      },
      saved: record(null),
    };
  } catch (error) {
    const reason = error instanceof z.ZodError ? z.prettifyError(error) : String(error);
    return {
      board: {
        ...createDefaultBoard(),
        notice: `The Paseo board at ${source} could not be imported, so this is a new one. Details are in ${recordFile(dataDir)}`,
      },
      saved: record(reason),
    };
  }
}
