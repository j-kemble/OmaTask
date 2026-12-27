import path from "node:path";
import { createCommands } from "./commands";
import { importBoard, readImportRecord } from "./importer";
import { BOARD_FILENAME, dataDir, importSource, socketPath } from "./paths";
import { startServer } from "./server";
import { createBoardStore } from "./store";
import { VERSION } from "./version";

async function main(): Promise<void> {
  const directory = dataDir();
  const store = createBoardStore({
    file: path.join(directory, BOARD_FILENAME),
    firstBoard: () => importBoard(importSource(), directory),
  });
  await store.load();
  const socket = socketPath();
  const server = await startServer({
    socketPath: socket,
    store,
    commands: createCommands(store),
    info: { version: VERSION, dataDir: directory, import: await readImportRecord(directory) },
  });
  console.log(`[taskview] Serving ${directory} on ${socket}`);

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    // Saving comes first: closing the store waits for changes that are under way.
    await store.close();
    await server.close();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

main().catch((error) => {
  console.error("[taskview]", error);
  process.exit(1);
});
