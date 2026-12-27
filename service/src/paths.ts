import os from "node:os";
import path from "node:path";

export const DIR_MODE = 0o700;
export const FILE_MODE = 0o600;
export const BOARD_FILENAME = "board.json";

type Env = Record<string, string | undefined>;

/** The XDG rules ignore a relative path. */
function xdg(value: string | undefined, fallback: string): string {
  return value && path.isAbsolute(value) ? value : fallback;
}

export function dataDir(env: Env = process.env): string {
  if (env.TASKVIEW_DATA_DIR) return path.resolve(env.TASKVIEW_DATA_DIR);
  const base = xdg(env.XDG_DATA_HOME, path.join(os.homedir(), ".local", "share"));
  return path.join(base, "taskview");
}

export function socketPath(env: Env = process.env): string {
  if (env.TASKVIEW_SOCKET) return path.resolve(env.TASKVIEW_SOCKET);
  const base = xdg(env.XDG_RUNTIME_DIR, `/run/user/${process.getuid?.() ?? 0}`);
  return path.join(base, "taskview", "taskview.sock");
}

/** The board file to import on the first start, or null for none. */
export function importSource(env: Env = process.env): string | null {
  if (env.TASKVIEW_IMPORT_FROM !== undefined) {
    return env.TASKVIEW_IMPORT_FROM ? path.resolve(env.TASKVIEW_IMPORT_FROM) : null;
  }
  const paseoHome = env.PASEO_HOME?.trim() || path.join(os.homedir(), ".paseo");
  return path.join(paseoHome, "plugin-data", "taskview", BOARD_FILENAME);
}
