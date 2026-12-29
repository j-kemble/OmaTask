/** Runs one CLI request: shell strings become typed input, and results become text. */
import { z } from "zod";
import { type Caller, type Command, type CommandResult } from "./commands";
import { type Actor, TERMINAL_AGENT_PREFIX, USER } from "./model";

export const commandRequestSchema = z.object({
  command: z.string(),
  /** Typed input. */
  input: z.record(z.string(), z.unknown()).optional(),
  /** Input as given in a shell, where everything is text. Used when there is no `input`. */
  args: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional(),
  caller: z.object({
    kind: z.enum(["user", "agent"]).default("agent"),
    name: z.string().trim().min(1).max(80),
    provider: z.string().max(80).optional(),
    agentId: z.string().max(200).optional(),
    cwd: z.string(),
  }),
});

interface JsonSchema {
  type?: string | string[];
  enum?: unknown[];
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  description?: string;
}

function accepts(schema: JsonSchema, type: string): boolean {
  if (schema.type === type) return true;
  if (Array.isArray(schema.type) && schema.type.includes(type)) return true;
  return schema.anyOf?.some((option) => accepts(option, type)) ?? false;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** One shell word as what `schema` wants. A word that does not fit stays text, for zod to refuse. */
function typed(schema: JsonSchema, text: string): unknown {
  if (text === "null" && accepts(schema, "null")) return null;
  if (accepts(schema, "boolean") && (text === "true" || text === "false")) return text === "true";
  if ((accepts(schema, "integer") || accepts(schema, "number")) && /^-?\d+$/.test(text)) {
    return Number(text);
  }
  if (accepts(schema, "object")) return parseJson(text) ?? text;
  return text;
}

/** Options are matched without regard for how their words are joined: `--due-date`, `--dueDate`. */
const plain = (key: string) => key.replaceAll("-", "").toLowerCase();

function fitArguments(
  name: string,
  schema: JsonSchema,
  args: Record<string, string | string[]>,
): Record<string, unknown> {
  const properties = schema.properties ?? {};
  const keys = new Map(Object.keys(properties).map((key) => [plain(key), key]));
  const input: Record<string, unknown> = {};
  for (const [given, value] of Object.entries(args)) {
    const key = keys.get(plain(given));
    if (key === undefined) {
      throw new Error(`Unknown option --${given}. See: omatask help ${name}`);
    }
    const property = properties[key]!;
    const values = [value].flat();
    if (accepts(property, "array")) {
      const array = property.type === "array" ? property : property.anyOf?.find((o) => o.type === "array");
      const whole = values.length === 1 && values[0]!.startsWith("[") ? parseJson(values[0]!) : null;
      const items = Array.isArray(whole) ? whole : values.map((item) => typed(array?.items ?? {}, item));
      const previous = input[key];
      input[key] = Array.isArray(previous) ? previous.concat(items) : items;
    } else if (values.length > 1 || Object.hasOwn(input, key)) {
      throw new Error(`--${given} was given more than once`);
    } else {
      input[key] = typed(property, values[0]!);
    }
  }
  return input;
}

const inputSchemas = new WeakMap<Command, JsonSchema>();

function inputSchema(command: Command): JsonSchema {
  let schema = inputSchemas.get(command);
  if (!schema) {
    schema = z.toJSONSchema(command.input, { io: "input" }) as JsonSchema;
    inputSchemas.set(command, schema);
  }
  return schema;
}

/** `create` takes a list of tasks. In a shell, the options describe one. */
function shellSchema(command: Command): JsonSchema {
  const schema = inputSchema(command);
  return command.name === "create" ? (schema.properties?.tasks?.items ?? schema) : schema;
}

const POSITIONAL: Record<string, string> = {
  get: "T-12 [T-13 ...]",
  create: '"Title"',
  update: "T-12",
  move: "T-12 [T-13 ...] COLUMN",
  comment: 'T-12 "text"',
  checklist: "T-12",
  archive: "T-12 [T-13 ...] archive|restore|delete",
  columns: "[list|create|update|move|delete]",
  priorities: "[list|create|update|move|delete]",
  projects: "[list|create|update|delete]",
  "notes-read": "[N-1 ...]",
  "notes-write": "create|update|delete",
};

function valueHint(schema: JsonSchema): string {
  const plainSchema = schema.anyOf?.find((option) => option.type !== "null") ?? schema;
  if (plainSchema.enum) return plainSchema.enum.join("|");
  if (plainSchema.type === "array") {
    return plainSchema.items?.type === "object" ? "JSON" : "TEXT (repeatable)";
  }
  if (plainSchema.type === "boolean") return "true|false";
  return plainSchema.type === "integer" ? "N" : "TEXT";
}

function helpFor(command: Command): string {
  const schema = shellSchema(command);
  const options = Object.entries(schema.properties ?? {}).map(([key, property]) => {
    const flag = key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    const required = schema.required?.includes(key) ? " (required)" : "";
    const hint = valueHint(property);
    // The colors are listed once, in the description.
    const value = hint.length > 60 ? "TEXT" : hint;
    return `  --${flag} ${value}${required}\n      ${property.description ?? ""}`;
  });
  const many = command.name === "create" ? `\n\nSeveral at once, all or none:\n  omatask create '{"tasks":[{"title":"..."},{"title":"..."}]}'` : "";
  const usage = ["omatask", command.name, POSITIONAL[command.name], "[options]"].filter(Boolean);
  return `${usage.join(" ")}\n\n${command.description}\n\nOptions:\n${options.join("\n")}${many}`;
}

function help(commands: readonly Command[], topic: string | undefined): CommandResult {
  const command = commands.find((candidate) => candidate.name === topic);
  if (command) return { text: helpFor(command), data: inputSchema(command) };
  const lines = commands.map((each) => `  ${each.name.padEnd(12)} ${each.title}`);
  const text = `Commands:\n${lines.join("\n")}`;
  return topic ? { isError: true, text: `No command "${topic}". ${text}` } : { text };
}

function actorOf(caller: z.output<typeof commandRequestSchema>["caller"]): Actor {
  if (caller.kind === "user") return USER;
  return {
    kind: "agent",
    agentId: caller.agentId || `${TERMINAL_AGENT_PREFIX}${caller.name}`,
    ...(caller.provider ? { provider: caller.provider } : {}),
    name: caller.name,
  };
}

export async function runCommand(
  commands: readonly Command[],
  request: z.output<typeof commandRequestSchema>,
  signal?: AbortSignal,
): Promise<CommandResult> {
  if (request.command === "help") {
    const topic = request.input?.topic ?? request.args?.topic;
    return help(commands, typeof topic === "string" ? topic : undefined);
  }
  const command = commands.find((candidate) => candidate.name === request.command);
  if (!command) {
    return { isError: true, text: `Unknown command "${request.command}". See: omatask help` };
  }
  let input = request.input;
  if (!input) {
    try {
      input = fitArguments(command.name, shellSchema(command), request.args ?? {});
    } catch (error) {
      return { isError: true, text: error instanceof Error ? error.message : String(error) };
    }
  }
  if (command.name === "create" && !("tasks" in input)) input = { tasks: [input] };
  const caller: Caller = { actor: actorOf(request.caller), cwd: request.caller.cwd, signal };
  return command.run(input, caller);
}
