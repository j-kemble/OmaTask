/** Serves the board on a Unix socket, as API.md describes. */
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { z } from "zod";
import type { Command } from "./commands";
import type { ImportRecord } from "./importer";
import { type Board, USER } from "./model";
import { type BoardOpInput, boardOpSchema } from "./ops";
import { DIR_MODE, FILE_MODE } from "./paths";
import { BoardError } from "./reducer";
import { commandRequestSchema, runCommand } from "./run-command";
import { originSchema } from "./session";
import type { BoardStore } from "./store";
import { localDate, summarize } from "./summary";

export const PROTOCOL = 1;
export const MAX_REQUEST_BYTES = 5 * 1024 * 1024;
const NEWLINE = 0x0a;

type ErrorCode = "refused" | "invalid" | "unknown_method" | "internal";

class RequestError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface ServerOptions {
  socketPath: string;
  store: BoardStore;
  commands: readonly Command[];
  info: { version: string; dataDir: string; import: ImportRecord | null };
  /** For tests. */
  now?: () => Date;
  /** How often to look whether the day changed. */
  dayCheckMs?: number;
}

export interface BoardServer {
  close(): Promise<void>;
}

const requestSchema = z.object({
  id: z.union([z.string(), z.number()]),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).default({}),
});
const subscribeSchema = z.object({ topics: z.array(z.enum(["board", "summary"])) });
const applySchema = z.object({ op: boardOpSchema, origin: originSchema.optional() });

/** Text that is too long, or a date that does not exist, is the user's to fix, not a client's bug. */
function parseApply(params: unknown): z.output<typeof applySchema> {
  const parsed = applySchema.safeParse(params);
  if (parsed.success) return parsed.data;
  const { issues } = parsed.error;
  if (issues.every(({ code }) => ["too_big", "too_small", "custom"].includes(code))) {
    const lines = issues.map(({ path: at, message }) => `${at.slice(1).join(".")}: ${message}`);
    throw new RequestError("refused", lines.join("\n"));
  }
  throw new RequestError("invalid", z.prettifyError(parsed.error));
}

function parse<Schema extends z.ZodType>(schema: Schema, value: unknown): z.output<Schema> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new RequestError("invalid", z.prettifyError(parsed.error));
  return parsed.data;
}

/** Whether a server is already answering on the socket. */
function inUse(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.connect(socketPath);
    probe.once("connect", () => {
      probe.destroy();
      resolve(true);
    });
    probe.once("error", () => resolve(false));
  });
}

export async function startServer(options: ServerOptions): Promise<BoardServer> {
  const { socketPath, store, commands, info } = options;
  const now = options.now ?? (() => new Date());
  const connections = new Set<Connection>();

  // The board is the same for every connection, so it is turned into text once.
  let boardText: { board: Board; text: string } | null = null;
  function currentBoardText(): string {
    const board = store.snapshot();
    if (boardText?.board !== board) boardText = { board, text: JSON.stringify(board) };
    return boardText.text;
  }

  class Connection {
    private readonly abort = new AbortController();
    private chunks: Buffer[] = [];
    private size = 0;
    private answering = 0;
    private ended = false;
    /** The socket's buffer is full. Events wait, and only the latest state is sent after. */
    private full = false;
    private topics = new Set<string>();
    private boardDue = false;
    private boardSent = false;
    private changedTasks = new Map<string, boolean>();
    private changedNotes = new Map<string, boolean>();
    private summarySent = "";

    constructor(readonly socket: net.Socket) {
      socket.on("data", (chunk) => this.receive(chunk));
      socket.on("drain", () => {
        this.full = false;
        this.push();
      });
      // `nc` and the like close their side after the question and still want the answer.
      socket.on("end", () => {
        this.ended = true;
        this.endWhenDone();
      });
      socket.on("error", () => socket.destroy());
      socket.on("close", () => {
        this.abort.abort();
        connections.delete(this);
      });
    }

    changed(taskIds: readonly string[], noteIds: readonly string[], byAgent: boolean): void {
      if (!this.topics.has("board")) return;
      for (const id of taskIds) this.changedTasks.set(id, byAgent);
      for (const id of noteIds) this.changedNotes.set(id, byAgent);
      this.boardDue = true;
    }

    /** Sends the events that are due. */
    push(): void {
      if (this.full || this.socket.destroyed) return;
      if (this.topics.has("summary")) {
        const summary = summarize(store.snapshot(), localDate(now()));
        const { revision: _, ...values } = summary;
        const key = JSON.stringify(values);
        if (key !== this.summarySent) {
          this.summarySent = key;
          this.write(JSON.stringify({ event: "summary", data: summary }));
        }
      }
      if (this.boardDue && !this.full) {
        const byAgent = [...this.changedTasks, ...this.changedNotes].flatMap(([id, agent]) =>
          agent ? [id] : [],
        );
        const change = this.boardSent
          ? { taskIds: [...this.changedTasks.keys()], noteIds: [...this.changedNotes.keys()], byAgent }
          : null;
        this.boardDue = false;
        this.boardSent = true;
        this.changedTasks.clear();
        this.changedNotes.clear();
        const session = JSON.stringify(store.session());
        this.write(
          `{"event":"board","data":{"session":${session},"change":${JSON.stringify(change)},"board":${currentBoardText()}}}`,
        );
      }
    }

    private write(line: string): void {
      if (this.socket.destroyed || this.socket.writableEnded) return;
      if (!this.socket.write(`${line}\n`)) this.full = true;
    }

    private receive(chunk: Buffer): void {
      let start = 0;
      for (let end = chunk.indexOf(NEWLINE); end !== -1; end = chunk.indexOf(NEWLINE, start)) {
        this.chunks.push(chunk.subarray(start, end));
        this.size += end - start;
        if (this.tooLong()) return;
        const line = Buffer.concat(this.chunks).toString("utf8");
        this.chunks = [];
        this.size = 0;
        start = end + 1;
        if (line.trim()) void this.answer(line);
      }
      if (start < chunk.length) {
        this.chunks.push(chunk.subarray(start));
        this.size += chunk.length - start;
        this.tooLong();
      }
    }

    private tooLong(): boolean {
      if (this.size <= MAX_REQUEST_BYTES) return false;
      this.socket.destroy();
      return true;
    }

    private async answer(line: string): Promise<void> {
      this.answering += 1;
      let id: string | number | null = null;
      try {
        let raw: unknown;
        try {
          raw = JSON.parse(line);
        } catch {
          throw new RequestError("invalid", "The request is not valid JSON");
        }
        const given = (raw as { id?: unknown } | null)?.id;
        if (typeof given === "string" || typeof given === "number") id = given;
        const { method, params } = parse(requestSchema, raw);
        const result = await this.handle(method, params);
        this.write(typeof result === "string" ? `{"id":${JSON.stringify(id)},"result":${result}}` : JSON.stringify({ id, result }));
      } catch (error) {
        this.write(JSON.stringify({ id, error: describe(error) }));
      }
      // After the answer, so that a subscriber knows it is subscribed before the first event.
      this.push();
      this.answering -= 1;
      this.endWhenDone();
    }

    /** The result, or its JSON when that is already at hand. */
    private async handle(method: string, params: Record<string, unknown>): Promise<unknown> {
      switch (method) {
        case "hello":
          return { protocol: PROTOCOL, ...info, session: store.session() };
        case "board.get":
          return `{"session":${JSON.stringify(store.session())},"board":${currentBoardText()}}`;
        case "subscribe": {
          const { topics } = parse(subscribeSchema, params);
          this.topics = new Set(topics);
          this.boardDue = this.topics.has("board");
          this.boardSent = false;
          this.changedTasks.clear();
          this.changedNotes.clear();
          this.summarySent = "";
          return { topics: [...this.topics] };
        }
        case "apply": {
          const { op, origin } = parseApply(params);
          const { board, taskIds, columnId, noteId, projectId } = await store.apply(
            op as BoardOpInput,
            USER,
            { origin },
          );
          return { revision: board.revision, taskIds, columnId, noteId, projectId };
        }
        case "command":
          return runCommand(commands, parse(commandRequestSchema, params), this.abort.signal);
        default:
          throw new RequestError("unknown_method", `Unknown method "${method}"`);
      }
    }

    private endWhenDone(): void {
      if (this.ended && this.answering === 0) this.socket.end();
    }
  }

  function describe(error: unknown): { code: ErrorCode; message: string } {
    if (error instanceof RequestError) return { code: error.code, message: error.message };
    if (error instanceof BoardError) return { code: "refused", message: error.message };
    console.error("[taskview]", error);
    return { code: "internal", message: error instanceof Error ? error.message : String(error) };
  }

  const directory = path.dirname(socketPath);
  await fs.mkdir(directory, { recursive: true, mode: DIR_MODE });
  if (await inUse(socketPath)) throw new Error(`Another process serves ${socketPath}`);
  await fs.rm(socketPath, { force: true });

  const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    connections.add(new Connection(socket));
  });
  // Private from the start, not only after a chmod.
  const umask = process.umask(0o177);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, resolve);
    });
  } finally {
    process.umask(umask);
  }
  await fs.chmod(socketPath, FILE_MODE);

  const unsubscribe = store.subscribe((_board, { taskIds, noteIds, actor }) => {
    for (const connection of connections) {
      connection.changed(taskIds, noteIds, actor.kind === "agent");
      connection.push();
    }
  });
  // "Due today" changes at midnight. A timer set for then would run late after a suspend.
  let day = localDate(now());
  const clock = setInterval(() => {
    const today = localDate(now());
    if (today === day) return;
    day = today;
    for (const connection of connections) connection.push();
  }, options.dayCheckMs ?? 30_000);
  clock.unref();

  return {
    async close() {
      clearInterval(clock);
      unsubscribe();
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      // Answers already written still reach their readers.
      for (const { socket } of connections) socket.end();
      const cutOff = setTimeout(() => {
        for (const { socket } of connections) socket.destroy();
      }, 300);
      await closed;
      clearTimeout(cutOff);
      await fs.rm(socketPath, { force: true });
    },
  };
}
