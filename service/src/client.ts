import net from "node:net";

const NEWLINE = 0x0a;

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

/**
 * Calls `onLine` with each line. Only `\n` ends one: `node:readline` also splits on U+2028 and
 * U+2029, which JSON leaves as they are inside strings.
 */
export function readLines(input: NodeJS.ReadableStream, onLine: (line: string) => void): void {
  let chunks: Buffer[] = [];
  input.on("data", (chunk: Buffer) => {
    let start = 0;
    for (let end = chunk.indexOf(NEWLINE); end !== -1; end = chunk.indexOf(NEWLINE, start)) {
      chunks.push(chunk.subarray(start, end));
      const line = Buffer.concat(chunks).toString("utf8");
      chunks = [];
      start = end + 1;
      if (line.trim()) onLine(line);
    }
    if (start < chunk.length) chunks.push(chunk.subarray(start));
  });
}

function parseMessage(line: string): Record<string, any> {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    // Named below, like any other answer that makes no sense.
  }
  if (typeof message !== "object" || message === null || Array.isArray(message)) {
    throw new Error("The service sent an answer that cannot be read");
  }
  return message as Record<string, any>;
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
      readLines(socket, (line) => {
        try {
          const message = parseMessage(line);
          if (message.error) reject(new Error(message.error.message ?? "The service refused"));
          else if ("result" in message) resolve(message.result);
          else throw new Error("The service sent an answer that cannot be read");
        } catch (error) {
          reject(error);
        }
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
  try {
    await new Promise<void>((resolve, reject) => {
      socket.on("error", reject);
      socket.on("close", () => resolve());
      readLines(socket, (line) => {
        try {
          const message = parseMessage(line);
          if (message.error) throw new Error(message.error.message ?? "The service refused");
          if ("event" in message) onEvent(line);
          else if (!("result" in message)) throw new Error("The service sent an answer that cannot be read");
        } catch (error) {
          reject(error);
        }
      });
      socket.write(`${JSON.stringify({ id: 1, method: "subscribe", params: { topics } })}\n`);
    });
  } finally {
    socket.destroy();
  }
}
