// The Task View board from a terminal. Asks the service, which is the only writer.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isNotRunning, request, watch } from "./client";
import { socketPath } from "./paths";
import { VERSION } from "./version";

const USAGE = `taskview: read and change the Task View board

  taskview list [--column todo] [--project name] [--assignee me|unassigned|name] [--query text]
  taskview get T-12 [T-13 ...]
  taskview create "Title" [--column todo] [--priority high] [--project name] [--description "..."]
  taskview update T-12 [--assignee me] [--priority high] [--title "..."]
  taskview move T-12 [T-13 ...] in-progress [--position top]
  taskview comment T-12 "what was done"
  taskview checklist T-12 [--check ITEM_ID] [--add "text"]
  taskview archive T-12 [T-13 ...] archive|restore|delete
  taskview columns | priorities | projects    list; or create, update, move, delete
  taskview notes-read [N-1 ...]
  taskview notes-write create --title "..." --body "..."

  taskview board              the whole board as JSON
  taskview watch [--summary]  live events, one JSON object per line
  taskview status             whether the service runs, and where its data is
  taskview open [T-12]        shows the app, on that task
  taskview help <command>     every option of a command

A value of "-" is read from standard input:  taskview comment T-12 - < report.md
Options also go as one JSON object:          taskview create '{"tasks":[{"title":"..."}]}'
--json prints data for programs. --as "Name" signs the change (default: TASKVIEW_AS, or this
terminal); --as user signs it as you.`;

const NOT_RUNNING = `Task View is not running. Start it with: systemctl --user start taskview
Logs: journalctl --user -u taskview`;

class UsageError extends Error {}

interface Arguments {
  words: string[];
  options: Record<string, string | string[]>;
  json: boolean;
  summary: boolean;
  help: boolean;
  as: string | undefined;
}

let stdin: string | undefined;
function valueOf(text: string): string {
  if (text !== "-") return text;
  stdin ??= fs.readFileSync(0, "utf8").replace(/\n$/, "");
  return stdin;
}

function parseArguments(argv: readonly string[]): Arguments {
  const result: Arguments = {
    words: [],
    options: {},
    json: false,
    summary: false,
    help: false,
    as: undefined,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--") {
      result.words.push(...argv.slice(index + 1));
      break;
    }
    if (arg === "--json" || arg === "--summary" || arg === "--help") {
      result[arg.slice(2) as "json" | "summary" | "help"] = true;
      continue;
    }
    if (arg === "-h") {
      result.help = true;
      continue;
    }
    if (!arg.startsWith("--")) {
      result.words.push(arg);
      continue;
    }
    const equals = arg.indexOf("=");
    const key = arg.slice(2, equals === -1 ? undefined : equals);
    const raw = equals === -1 ? argv[(index += 1)] : arg.slice(equals + 1);
    if (raw === undefined) throw new UsageError(`--${key} needs a value`);
    const value = valueOf(raw);
    if (key === "as") {
      result.as = value;
      continue;
    }
    // A repeated option collects into a list.
    const before = Object.hasOwn(result.options, key) ? [result.options[key]!].flat() : null;
    result.options[key] = before ? [...before, value] : value;
  }
  return result;
}

/** The plain words each command takes, as options. */
function positional(command: string, words: readonly string[]): Record<string, string | string[]> {
  const [first, ...rest] = words;
  if (first === undefined) return {};
  const only = (options: Record<string, string>) => {
    if (rest.length > 0) {
      throw new UsageError(`Unexpected "${rest[0]}". Put text with spaces in quotes. See: taskview help ${command}`);
    }
    return options;
  };
  switch (command) {
    case "get":
    case "notes-read":
      return { ids: [...words] };
    case "move":
      if (words.length < 2) throw new UsageError("Usage: taskview move T-12 [T-13 ...] <column>");
      return { ids: words.slice(0, -1), column: words.at(-1)! };
    case "archive":
      if (words.length < 2) {
        throw new UsageError("Usage: taskview archive T-12 archive|restore|delete");
      }
      return { ids: words.slice(0, -1), action: words.at(-1)! };
    case "comment":
      return { id: first, ...(rest.length ? { body: rest.map(valueOf).join(" ") } : {}) };
    case "create":
      return only({ title: first });
    case "update":
    case "checklist":
      return only({ id: first });
    case "columns":
    case "priorities":
    case "projects":
    case "notes-write":
      return only({ action: first });
    default:
      throw new UsageError(`Unexpected "${first}". See: taskview help ${command}`);
  }
}

/** Whose name the change gets. Without a known agent it is still a terminal, not the user. */
function caller(as: string | undefined) {
  const { env } = process;
  const signed = as || env.TASKVIEW_AS;
  const cwd = process.cwd();
  if (signed?.trim().toLowerCase() === "user") return { kind: "user", name: "You", cwd };
  const provider =
    env.TASKVIEW_PROVIDER ||
    (env.CLAUDECODE ? "claude" : env.CODEX_THREAD_ID ? "codex" : undefined);
  const label = provider ? `${provider[0]!.toUpperCase()}${provider.slice(1)}` : "Terminal";
  const terminal = env.PASEO_TERMINAL_ID?.slice(0, 4);
  return {
    kind: "agent",
    name: signed || (terminal ? `${label} ${terminal}` : label),
    provider,
    // A signature names someone else than the agent this runs in.
    agentId: signed ? undefined : env.PASEO_AGENT_ID || undefined,
    cwd,
  };
}

/** The answer is complete before the process ends, also when it goes to a slow pipe. */
function print(text: string): void {
  process.stdout.write(`${text}\n`);
}

function findApp(): string | null {
  const folders = [...(process.env.PATH ?? "").split(path.delimiter), path.join(os.homedir(), ".local/bin")];
  for (const folder of folders) {
    const file = path.join(folder, "taskview-app");
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return file;
    } catch {
      // Look on.
    }
  }
  return null;
}

async function main(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "-h") {
    print(USAGE);
    return 0;
  }
  if (command === "--version") {
    print(VERSION);
    return 0;
  }
  const socket = socketPath();
  const isObject = rest[0]?.startsWith("{") ?? false;
  const { words, options, json, summary, help, as } = parseArguments(isObject ? rest.slice(1) : rest);

  if (help) return ask(socket, { command: "help", args: { topic: command } }, false);
  switch (command) {
    case "help":
      if (words.length === 0) {
        print(USAGE);
        return 0;
      }
      return ask(socket, { command, args: { topic: words[0]! } }, json);
    case "board":
      print(JSON.stringify((await request(socket, "board.get", {})).board));
      return 0;
    case "watch":
      await watch(socket, [summary ? "summary" : "board"], print);
      console.error("The service stopped.");
      return 1;
    case "status": {
      const info = await request(socket, "hello", {});
      if (json) print(JSON.stringify(info));
      else {
        print(`Task View ${info.version} is running (protocol ${info.protocol}).`);
        print(`Data:   ${info.dataDir}\nSocket: ${socket}`);
        if (info.import?.error) print(`Import from ${info.import.from} failed: ${info.import.error}`);
        else if (info.import) {
          print(`Imported ${info.import.tasks} tasks from ${info.import.from} at ${info.import.at}`);
        }
      }
      return 0;
    }
    case "open": {
      const app = findApp();
      if (!app) throw new UsageError("The app (taskview-app) is not installed.");
      const child = spawn(app, words[0] ? ["task", words[0]] : [], { detached: true, stdio: "ignore" });
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", reject);
      });
      child.unref();
      return 0;
    }
  }

  let body: Record<string, unknown>;
  if (isObject) {
    try {
      body = { input: JSON.parse(rest[0]!) };
    } catch (error) {
      throw new UsageError(`That is not valid JSON: ${(error as Error).message}`);
    }
    const extra = words[0] ?? Object.keys(options)[0];
    if (extra) throw new UsageError(`Put "${extra}" in the JSON object too`);
  } else {
    body = { args: { ...positional(command, words), ...options } };
  }
  return ask(socket, { command, ...body }, json, as);
}

async function ask(
  socket: string,
  body: Record<string, unknown>,
  json: boolean,
  as?: string,
): Promise<number> {
  const reply = await request(socket, "command", { ...body, caller: caller(as) });
  if (reply.isError) {
    console.error(reply.text);
    return 1;
  }
  print(json ? JSON.stringify(reply.data ?? { text: reply.text }) : reply.text);
  return 0;
}

// `taskview list | head` closes the pipe early, which is no failure.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  process.exit(error.code === "EPIPE" ? 0 : 1);
});

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    console.error(isNotRunning(error) ? NOT_RUNNING : (error as Error).message);
    process.exitCode = 1;
  },
);
