import os from "node:os";
import path from "node:path";

export const DIR_MODE = 0o700;
export const FILE_MODE = 0o600;
export const BOARD_FILENAME = "board.json";

export function isProjectPath(value: string | null): value is string {
  return value !== null && path.isAbsolute(value) && !value.includes("\0");
}

/** Lexical normalization also works for folders that do not exist yet. */
export function normalizeProjectPath(value: string): string {
  return path.resolve(value);
}

type Env = Record<string, string | undefined>;

/** The XDG rules ignore a relative path. */
function xdg(value: string | undefined, fallback: string): string {
  return value && path.isAbsolute(value) ? value : fallback;
}

export function dataDir(env: Env = process.env): string {
  if (env.OMATASK_DATA_DIR) return path.resolve(env.OMATASK_DATA_DIR);
  const base = xdg(env.XDG_DATA_HOME, path.join(os.homedir(), ".local", "share"));
  return path.join(base, "omatask");
}

export function socketPath(env: Env = process.env): string {
  if (env.OMATASK_SOCKET) return path.resolve(env.OMATASK_SOCKET);
  const base = xdg(env.XDG_RUNTIME_DIR, `/run/user/${process.getuid?.() ?? 0}`);
  return path.join(base, "omatask", "omatask.sock");
}

/** The board file to import on the first start, or null for none. */
export function importSource(env: Env = process.env): string | null {
  if (env.OMATASK_IMPORT_FROM !== undefined) {
    return env.OMATASK_IMPORT_FROM ? path.resolve(env.OMATASK_IMPORT_FROM) : null;
  }
  const paseoHome = env.PASEO_HOME?.trim() || path.join(os.homedir(), ".paseo");
  return path.join(paseoHome, "plugin-data", "taskview", BOARD_FILENAME);
}
