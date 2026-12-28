/** Serves the board on a Unix socket, as API.md describes. */
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { z } from "zod";
import type { Command } from "./commands";
import type { ImportRecord } from "./importer";
import { type Board, USER } from "./model";
import { type BoardOpInput, boardOpSchema } from "./ops";
import { DIR_MODE } from "./paths";
import { BoardError } from "./reducer";
import { commandRequestSchema, runCommand } from "./run-command";
import { originSchema } from "./session";
import type { BoardStore } from "./store";
import { localDate, summarize } from "./summary";

export const PROTOCOL = 1;
export const MAX_REQUEST_BYTES = 5 * 1024 * 1024;
/** Requests of one connection that are worked on at the same time. */
export const MAX_ANSWERING = 8;
const NEWLINE = 0x0a;
const utf8 = new TextDecoder("utf-8", { fatal: true });
const lossyUtf8 = new TextDecoder();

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

function readId(value: unknown): string | number | null {
  const id = (value as { id?: unknown } | null)?.id;
  if (typeof id === "string") return id;
  return typeof id === "number" && Number.isFinite(id) ? id : null;
}

function recoverId(line: Buffer): string | number | null {
  try {
    const id = readId(JSON.parse(lossyUtf8.decode(line)));
    return typeof id === "string" && id.includes("\uFFFD") ? null : id;
  } catch {
    return null;
  }
}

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

/** Only a refused connection to an owned socket is evidence that it can be removed. */
async function removeStaleSocket(socketPath: string): Promise<void> {
  const stat = () => fs.lstat(socketPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  const entry = await stat();
  if (!entry) return;
  if (!entry.isSocket() || entry.uid !== process.getuid?.()) {
    throw new Error(`Refusing to replace ${socketPath}: expected a socket owned by the current user`);
  }
  const inUse = await new Promise<boolean>((resolve, reject) => {
    const probe = net.connect(socketPath);
    probe.setTimeout(1000, () => {
      probe.destroy();
      reject(new Error(`Timed out checking ${socketPath}`));
    });
    probe.once("connect", () => {
      probe.destroy();
      resolve(true);
    });
    probe.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ECONNREFUSED" || error.code === "ENOENT") resolve(false);
      else reject(error);
    });
  });
  if (inUse) throw new Error(`Another process serves ${socketPath}`);
  const current = await stat();
  if (!current) return;
  if (entry.dev !== current.dev || entry.ino !== current.ino) {
    throw new Error(`The socket path changed while checking ${socketPath}`);
  }
  await fs.unlink(socketPath);
}

export async function startServer(options: ServerOptions): Promise<BoardServer> {
  const { socketPath, store, commands, info } = options;
  const now = options.now ?? (() => new Date());
  const connections = new Set<Connection>();

  let summaryText: { board: Board; day: string; key: string; line: string } | undefined;
  function currentSummaryText() {
    const board = store.snapshot();
    const day = localDate(now());
    if (summaryText?.board !== board || summaryText.day !== day) {
      const summary = summarize(board, day);
      const { revision: _, ...values } = summary;
      summaryText = {
        board,
        day,
        key: JSON.stringify([day, values]),
        line: JSON.stringify({ event: "summary", data: summary }),
      };
    }
    return summaryText;
  }

  class Connection {
    private readonly abort = new AbortController();
    private chunks: Buffer[] = [];
    private size = 0;
    /** Requests that were read and not started yet. */
    private waiting: Buffer[] = [];
    private nextRequest = 0;
    private starting = false;
    private answering = 0;
    private ended = false;
    /**
     * The socket's buffer is full. Events wait, and only the latest state is sent after. Requests
     * wait too, or a client that asks without reading would fill the memory with answers.
     */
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
        // Finish sending the current subscription before another request can replace it.
        this.push();
        this.work();
        this.endWhenDone();
      });
      // `nc` and the like close their side after the question and still want the answer.
      socket.on("end", () => {
        this.ended = true;
        this.endWhenDone();
      });
      socket.on("error", () => socket.destroy());
      socket.on("close", () => {
        this.waiting = [];
        this.nextRequest = 0;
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
      try {
        this.writeEvents();
      } catch (error) {
        console.error("[omatask] Could not send subscription events:", error);
        this.socket.destroy();
      }
    }

    private writeEvents(): void {
      if (this.topics.has("summary")) {
        const { key, line } = currentSummaryText();
        if (key !== this.summarySent) {
          this.summarySent = key;
          this.write(line);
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
          `{"event":"board","data":{"session":${session},"change":${JSON.stringify(change)},"board":${store.snapshotText()}}}`,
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
        const piece = chunk.subarray(start, end);
        this.size += end - start;
        if (this.tooLong()) return;
        const line = this.chunks.length ? Buffer.concat([...this.chunks, piece], this.size) : piece;
        this.chunks = [];
        this.size = 0;
        start = end + 1;
        if (line.length > 0) this.waiting.push(line);
      }
      if (start < chunk.length) {
        this.chunks.push(chunk.subarray(start));
        this.size += chunk.length - start;
        if (this.tooLong()) return;
      }
      this.work();
    }

    /** Starts what can be started, and reads no further while requests wait. */
    private work(): void {
      // Parsing can fail synchronously and finish an answer before this loop advances.
      if (this.starting) return;
      this.starting = true;
      try {
        while (this.hasWaiting() && !this.full && this.answering < MAX_ANSWERING) {
          // Nobody would get the answer, so a change here would be one the client never hears of.
          if (this.socket.destroyed || this.socket.writableEnded) {
            this.waiting = [];
            this.nextRequest = 0;
            return;
          }
          void this.answer(this.waiting[this.nextRequest++]!);
        }
      } finally {
        this.starting = false;
      }
      if (this.hasWaiting()) this.socket.pause();
      else {
        this.waiting = [];
        this.nextRequest = 0;
        if (this.socket.isPaused()) this.socket.resume();
      }
    }

    private hasWaiting(): boolean {
      return this.nextRequest < this.waiting.length;
    }

    private tooLong(): boolean {
      if (this.size <= MAX_REQUEST_BYTES) return false;
      this.socket.destroy();
      return true;
    }

    private async answer(line: Buffer): Promise<void> {
      this.answering += 1;
      let id: string | number | null = null;
      try {
        let text: string;
        try {
          text = utf8.decode(line);
        } catch {
          id = recoverId(line);
          throw new RequestError("invalid", "The request is not valid UTF-8");
        }
        if (!text.trim()) return;
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch {
          throw new RequestError("invalid", "The request is not valid JSON");
        }
        id = readId(raw);
        const { method, params } = parse(requestSchema, raw);
        const handled = this.handle(method, params);
        const result = handled instanceof Promise ? await handled : handled;
        this.write(typeof result === "string" ? `{"id":${JSON.stringify(id)},"result":${result}}` : JSON.stringify({ id, result }));
      } catch (error) {
        this.write(JSON.stringify({ id, error: describe(error) }));
      } finally {
        this.answering -= 1;
        // After the answer, so that a subscriber knows it is subscribed before the first event.
        this.push();
        // A paused socket learns only from a failed write that its client is gone.
        if (!this.starting && this.hasWaiting()) setImmediate(() => this.work());
        this.endWhenDone();
      }
    }

    /** The result, or its JSON when that is already at hand. */
    private handle(method: string, params: Record<string, unknown>): unknown {
      switch (method) {
        case "hello":
          return { protocol: PROTOCOL, ...info, session: store.session() };
        case "board.get":
          return `{"session":${JSON.stringify(store.session())},"board":${store.snapshotText()}}`;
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
          return store.apply(
            op as BoardOpInput,
            USER,
            { origin, signal: this.abort.signal },
          ).then(({ revision, taskIds, columnId, noteId, projectId }) => ({
            revision, taskIds, columnId, noteId, projectId,
          }));
        }
        case "command":
          return runCommand(commands, parse(commandRequestSchema, params), this.abort.signal);
        default:
          throw new RequestError("unknown_method", `Unknown method "${method}"`);
      }
    }

    private endWhenDone(): void {
      if (this.ended && !this.full && this.answering === 0 && !this.hasWaiting()) this.socket.end();
    }
  }

  function describe(error: unknown): { code: ErrorCode; message: string } {
    if (error instanceof RequestError) return { code: error.code, message: error.message };
    if (error instanceof BoardError) return { code: "refused", message: error.message };
    console.error("[omatask]", error);
    return { code: "internal", message: error instanceof Error ? error.message : String(error) };
  }

  const directory = path.dirname(socketPath);
  await fs.mkdir(directory, { recursive: true, mode: DIR_MODE });
  await removeStaleSocket(socketPath);

  const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    connections.add(new Connection(socket));
  });
  // The filesystem socket is created with owner-only read and write access.
  const umask = process.umask(0o177);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, resolve);
    });
  } finally {
    process.umask(umask);
  }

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
    },
  };
}
