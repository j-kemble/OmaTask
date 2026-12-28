import net from "node:net";

const NEWLINE = 0x0a;
const REQUEST_ID = 1;
const UNREADABLE = "The service sent an answer that cannot be read";

/** Error codes of the socket when no service is behind it. */
export function isNotRunning(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null | undefined)?.code;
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
 * Only `\n` ends a line. `node:readline` also splits on U+2028 and
 * U+2029, which JSON leaves as they are inside strings.
 */
function lineReader() {
  let chunks: Buffer[] = [];
  return function* lines(chunk: Buffer) {
    let start = 0;
    for (let end = chunk.indexOf(NEWLINE); end !== -1; end = chunk.indexOf(NEWLINE, start)) {
      const piece = chunk.subarray(start, end);
      const line = (chunks.length ? Buffer.concat([...chunks, piece]) : piece).toString("utf8");
      chunks = [];
      start = end + 1;
      if (line.trim()) yield line;
    }
    if (start < chunk.length) chunks.push(chunk.subarray(start));
  };
}

export function readLines(input: NodeJS.ReadableStream, onLine: (line: string) => void): void {
  const lines = lineReader();
  input.on("data", (chunk: Buffer) => {
    for (const line of lines(chunk)) onLine(line);
  });
}

function parseMessage(line: string): Record<string, unknown> {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    // Named below, like any other answer that makes no sense.
  }
  if (typeof message !== "object" || message === null || Array.isArray(message)) {
    throw new Error(UNREADABLE);
  }
  return message as Record<string, unknown>;
}

function resultOf(message: Record<string, unknown>): unknown {
  if ("error" in message) {
    const error = message.error;
    if (typeof error === "object" && error !== null && "message" in error &&
        typeof error.message === "string") throw new Error(error.message);
    throw new Error(UNREADABLE);
  }
  if (!("result" in message)) throw new Error(UNREADABLE);
  return message.result;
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
          if (!("event" in message) && message.id === REQUEST_ID) resolve(resultOf(message));
        } catch (error) {
          reject(error);
        }
      });
      socket.write(`${JSON.stringify({ id: REQUEST_ID, method, params })}\n`);
    });
  } finally {
    socket.destroy();
  }
}

/** Delivers subscribed events in order, waiting for the consumer before reading more. */
export async function watch(
  socketPath: string,
  topics: readonly string[],
  onEvent: (line: string) => void | Promise<void>,
): Promise<void> {
  const socket = await connect(socketPath);
  try {
    const lines = lineReader();
    const subscribedTopics = new Set(topics);
    let subscribed = false;
    socket.write(`${JSON.stringify({ id: REQUEST_ID, method: "subscribe", params: { topics } })}\n`);
    for await (const chunk of socket) {
      for (const line of lines(chunk)) {
        const message = parseMessage(line);
        if ("event" in message) {
          if (subscribed && typeof message.event === "string" && subscribedTopics.has(message.event)) {
            await onEvent(line);
          }
        } else if (message.id === REQUEST_ID) {
          resultOf(message);
          subscribed = true;
        }
      }
    }
    if (!subscribed) throw new Error("The service closed the connection before subscribing");
  } finally {
    socket.destroy();
  }
}
