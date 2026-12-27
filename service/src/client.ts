import net from "node:net";
import { createInterface } from "node:readline";

/** Error codes of the socket when no service is behind it. */
export function isNotRunning(error: unknown): boolean {
  const { code } = error as NodeJS.ErrnoException;
  return code === "ENOENT" || code === "ECONNREFUSED";
}

function connect(socketPath: string): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath);
    socket.once("connect", () => {
      socket.off("error", reject);
      resolve(socket);
    });
    socket.once("error", reject);
  });
}

/** Asks one question on its own connection. */
export async function request(
  socketPath: string,
  method: string,
  params: unknown,
  timeoutMs = 30_000,
): Promise<any> {
  const socket = await connect(socketPath);
  try {
    return await new Promise((resolve, reject) => {
      socket.setTimeout(timeoutMs, () => reject(new Error("The service did not answer in time")));
      socket.on("error", reject);
      socket.on("close", () => reject(new Error("The service closed the connection")));
      createInterface({ input: socket }).on("line", (line) => {
        const message = JSON.parse(line);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      });
      socket.write(`${JSON.stringify({ id: 1, method, params })}\n`);
    });
  } finally {
    socket.destroy();
  }
}

/** Calls `onEvent` with each event line, and resolves when the service goes away. */
export async function watch(
  socketPath: string,
  topics: readonly string[],
  onEvent: (line: string) => void,
): Promise<void> {
  const socket = await connect(socketPath);
  await new Promise<void>((resolve, reject) => {
    socket.on("error", reject);
    socket.on("close", () => resolve());
    createInterface({ input: socket }).on("line", (line) => {
      if ("event" in JSON.parse(line)) onEvent(line);
    });
    socket.write(`${JSON.stringify({ id: 1, method: "subscribe", params: { topics } })}\n`);
  });
}
