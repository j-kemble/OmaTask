import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DIR_MODE, FILE_MODE } from "./paths";

export interface Lock {
  release(): void;
}

const RETRY_MS = 200;
const SQLITE_BUSY = 5;

/** Returns null when another connection, in this process or any other, holds the lock. */
function tryLock(lockFile: string): DatabaseSync | null {
  const database = new DatabaseSync(lockFile, { timeout: 0 });
  try {
    // Nothing is ever written, so no journal file is needed.
    database.exec("PRAGMA journal_mode = MEMORY; BEGIN EXCLUSIVE");
    return database;
  } catch (error) {
    database.close();
    if ((error as { errcode?: number }).errcode === SQLITE_BUSY) return null;
    throw error;
  }
}

/**
 * Lets one store own a board file. The lock is an open SQLite transaction on an empty database next
 * to the board: the system holds it, and drops it when the process dies. The lock file is never
 * deleted, because a contender could then lock a different file under the same name. Waits `waitMs`
 * for a previous owner, such as the service before a restart, to stop.
 */
export async function acquireLock(file: string, waitMs = 5000): Promise<Lock> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: DIR_MODE });
  // Two paths to one directory must contend for one lock.
  const directory = await fs.realpath(path.dirname(file));
  const lockFile = path.join(directory, `${path.basename(file)}.lock`);
  const deadline = Date.now() + waitMs;
  for (;;) {
    const database = tryLock(lockFile);
    if (database) {
      // By path: closing a second descriptor of this file would drop the lock on POSIX.
      try {
        await fs.chmod(lockFile, FILE_MODE);
      } catch (error) {
        database.close();
        throw error;
      }
      return { release: () => database.close() };
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `Another Task View service is using ${file}. Stop one of them.`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
  }
}
