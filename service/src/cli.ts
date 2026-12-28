// The OmaTask board from a terminal. Asks the service, which is the only writer.
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isNotRunning, request, watch } from "./client";
import { socketPath } from "./paths";
import { forTerminal, jsonForTerminal } from "./terminal";
import { VERSION } from "./version";

const USAGE = `omatask: read and change the OmaTask board

  omatask list [--column todo] [--project name] [--assignee me|unassigned|name] [--query text]
  omatask get T-12 [T-13 ...]
  omatask create "Title" [--column todo] [--priority high] [--project name] [--description "..."]
  omatask update T-12 [--assignee me] [--priority high] [--title "..."]
  omatask move T-12 [T-13 ...] in-progress [--position top]
  omatask comment T-12 "what was done"
  omatask checklist T-12 [--check ITEM_ID] [--add "text"]
  omatask pause T-12 [T-13 ...] [resume]
  omatask archive T-12 [T-13 ...] archive|restore|delete
  omatask columns | priorities | projects    list; or create, update, move, delete
  omatask notes-read [N-1 ...]
  omatask notes-write create --title "..." --body "..."

  omatask board              the whole board as JSON
  omatask watch [--summary]  live events, one JSON object per line
  omatask status             whether the service runs, and where its data is
  omatask open [T-12]        shows the app, on that task
  omatask help <command>     every option of a command

A value of "-" is read from standard input:  omatask comment T-12 - < report.md
Options also go as one JSON object:          omatask create '{"tasks":[{"title":"..."}]}'
--json prints data for programs. --as "Name" signs the change (default: OMATASK_AS, or this
terminal); --as user signs it as you.`;

const NOT_RUNNING = `OmaTask is not running. Start it with: systemctl --user start omatask
Logs: journalctl --user -u omatask`;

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

function optionKey(key: string): string {
  return key.replaceAll("-", "").toLowerCase();
}

function parseArguments(argv: readonly string[]): Arguments {
  const result: Arguments = {
    words: [],
    options: Object.create(null),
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
    if (raw === undefined || (equals === -1 && raw.startsWith("--"))) {
      throw new UsageError(`--${key} needs a value`);
    }
    if (key === "as") {
      result.as = raw;
      continue;
    }
    // A repeated option collects into a list.
    const normalized = optionKey(key);
    const before = result.options[normalized];
    result.options[normalized] = before === undefined ? raw : [before].flat().concat(raw);
  }
  return result;
}

/** The plain words each command takes, as options. */
type PositionalValue = string | string[] | (() => string);

function positional(command: string, words: readonly string[]): Record<string, PositionalValue> {
  const [first, ...rest] = words;
  if (first === undefined) return {};
  const only = (options: Record<string, PositionalValue>) => {
    if (rest.length > 0) {
      throw new UsageError(`Unexpected "${rest[0]}". Put text with spaces in quotes. See: omatask help ${command}`);
    }
    return options;
  };
  switch (command) {
    case "get":
    case "notes-read":
      return { ids: [...words] };
    case "move":
      if (words.length < 2) throw new UsageError("Usage: omatask move T-12 [T-13 ...] <column>");
      return { ids: words.slice(0, -1), column: words.at(-1)! };
    case "pause":
      if (words.length >= 2 && (words.at(-1) === "pause" || words.at(-1) === "resume")) {
        return { ids: words.slice(0, -1), action: words.at(-1)! };
      }
      return { ids: [...words] };
    case "archive":
      if (words.length < 2) {
        throw new UsageError("Usage: omatask archive T-12 archive|restore|delete");
      }
      return { ids: words.slice(0, -1), action: words.at(-1)! };
    case "comment":
      return { id: first, ...(rest.length ? { body: () => rest.map(valueOf).join(" ") } : {}) };
    case "create":
      return only({ title: () => valueOf(first) });
    case "update":
    case "checklist":
      return only({ id: first });
    case "columns":
    case "priorities":
    case "projects":
    case "notes-write":
      return only({ action: first });
    default:
      throw new UsageError(`Unexpected "${first}". See: omatask help ${command}`);
  }
}

/** Whose name the change gets. Without a known agent it is still a terminal, not the user. */
function caller(as: string | undefined) {
  const { env } = process;
  const signed = as || env.OMATASK_AS;
  const cwd = process.cwd();
  if (signed?.trim().toLowerCase() === "user") return { kind: "user", name: "You", cwd };
  const provider =
    env.OMATASK_PROVIDER ||
    (env.CLAUDECODE ? "claude" : env.CODEX_THREAD_ID ? "codex" : undefined);
  const label = provider ? `${provider[0]!.toUpperCase()}${provider.slice(1)}` : "Terminal";
  return {
    kind: "agent",
    name: signed || label,
    provider,
    cwd,
  };
}

/** The answer is complete before the process ends, also when it goes to a slow pipe. */
function print(text: string): void {
  process.stdout.write(`${process.stdout.isTTY ? forTerminal(text) : text}\n`);
}

function printJson(json: string): boolean {
  return process.stdout.write(`${process.stdout.isTTY ? jsonForTerminal(json) : json}\n`);
}

function complain(text: string): void {
  process.stderr.write(`${process.stderr.isTTY ? forTerminal(text) : text}\n`);
}

function findApp(): string | null {
  const folders = [...(process.env.PATH ?? "").split(path.delimiter), path.join(os.homedir(), ".local/bin")];
  for (const folder of folders) {
    const file = path.join(folder, "omatask-app");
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
      printJson(JSON.stringify((await request(socket, "board.get", {})).board));
      return 0;
    case "watch":
      await watch(socket, [summary ? "summary" : "board"], async (line) => {
        if (!printJson(line)) await once(process.stdout, "drain");
      });
      complain("The service stopped.");
      return 1;
    case "status": {
      const info = await request(socket, "hello", {});
      if (json) printJson(JSON.stringify(info));
      else {
        print(`OmaTask ${info.version} is running (protocol ${info.protocol}).`);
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
      if (!app) throw new UsageError("The app (omatask-app) is not installed.");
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
    const fromWords = positional(command, words);
    const duplicate = Object.keys(options).find((key) => Object.hasOwn(fromWords, key));
    if (duplicate !== undefined) throw new UsageError(`--${duplicate} was already given positionally`);
    body = { args: Object.fromEntries([
      ...Object.entries(fromWords).map(([key, value]) => [key, typeof value === "function" ? value() : value]),
      ...Object.entries(options).map(([key, value]) => [key, Array.isArray(value) ? value.map(valueOf) : valueOf(value)]),
    ]) };
  }
  return ask(socket, { command, ...body }, json, as === undefined ? undefined : valueOf(as));
}

async function ask(
  socket: string,
  body: Record<string, unknown>,
  json: boolean,
  as?: string,
): Promise<number> {
  const reply = await request(socket, "command", { ...body, caller: caller(as) });
  if (reply.isError) {
    complain(reply.text);
    return 1;
  }
  if (json) printJson(JSON.stringify(reply.data ?? { text: reply.text }));
  else print(reply.text);
  return 0;
}

// `omatask list | head` closes the pipe early, which is no failure.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  process.exit(error.code === "EPIPE" ? 0 : 1);
});

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    complain(isNotRunning(error) ? NOT_RUNNING : (error as Error).message);
    process.exitCode = 1;
  },
);
