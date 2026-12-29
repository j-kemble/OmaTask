import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readLines, request, watch } from "../src/client";
import { forTerminal, jsonForTerminal } from "../src/terminal";

let dir: string;
let socketPath: string;
let server: net.Server | undefined;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "omatask-client-"));
  socketPath = path.join(dir, "s.sock");
});
afterEach(async () => {
  const running = server;
  server = undefined;
  if (running) await new Promise((resolve) => running.close(resolve));
  await fs.rm(dir, { recursive: true, force: true });
});

/** A service that says `reply` to whatever it is asked, and hangs up after. */
async function answering(reply: string): Promise<void> {
  const listening = net.createServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", () => socket.end(reply));
  });
  server = listening;
  await new Promise<void>((resolve) => listening.listen(socketPath, resolve));
}

const text = "one\u2028two\u2029three";

it("ends a line only at a newline, also in the middle of a character", () => {
  const input = new PassThrough();
  const lines: string[] = [];
  readLines(input, (line) => lines.push(line));
  for (const byte of Buffer.from(`${text}\n\nZoë 🎈\nunfinished`)) input.emit("data", Buffer.from([byte]));
  expect(lines).toEqual([text, "Zoë 🎈"]);
});

it("reads answers and events with Unicode line separators in them", async () => {
  await answering(`${JSON.stringify({ id: 1, result: { text } })}\n`);
  expect(await request(socketPath, "hello", {})).toEqual({ text });
  await new Promise((resolve) => server!.close(resolve));

  const event = JSON.stringify({ event: "summary", data: { name: text } });
  await answering(`{"id":1,"result":{}}\n${event}\n`);
  const seen: string[] = [];
  await watch(socketPath, ["summary"], (line) => { seen.push(line); });
  expect(seen).toEqual([event]);
});

it("matches replies by ID and ignores unrelated events", async () => {
  const other = '{"id":2,"error":{"message":"Wrong request"}}\n';
  const future = '{"event":"future","data":{}}\n';
  const result = '{"id":1,"result":{"topics":["summary"]}}\n';
  const event = '{"event":"summary","data":{}}';
  await answering(other + future + result);
  expect(await request(socketPath, "subscribe", {})).toEqual({ topics: ["summary"] });
  await new Promise((resolve) => server!.close(resolve));
  await answering(other + result + future + event + "\n");
  const seen: string[] = [];
  await watch(socketPath, ["summary"], async (line) => {
    await new Promise((resolve) => setImmediate(resolve));
    seen.push(line);
  });
  expect(seen).toEqual([event]);
});

it("reports an answer it cannot read", async () => {
  for (const reply of ["not json\n", "null\n", "[]\n", '{"id":1}\n']) {
    await answering(reply);
    await expect(request(socketPath, "hello", {})).rejects.toThrow(/cannot be read/);
    await new Promise((resolve) => server!.close(resolve));
  }
  await answering("not json\n");
  await expect(watch(socketPath, ["board"], () => {})).rejects.toThrow(/cannot be read/);
});

it("reports a subscription refusal", async () => {
  await answering('{"id":1,"error":{"message":"Subscription refused"}}\n');
  await expect(watch(socketPath, ["board"], () => {})).rejects.toThrow("Subscription refused");
});

it("shows control characters on a terminal without obeying them", () => {
  expect(forTerminal("a\tb\r\nc\u001b[1md\u009be\u007f Zoë 🎈")).toBe("a\tb\nc\ufffd[1md\ufffde\ufffd Zoë 🎈");
  const value = { text: "a\u001bb\u009bc\u007f\u2028Zoë" };
  const shown = jsonForTerminal(JSON.stringify(value));
  expect(shown).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
  expect(JSON.parse(shown)).toEqual(value);
});
