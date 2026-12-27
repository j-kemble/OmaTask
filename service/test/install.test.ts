/** Runs the installers in a home folder of their own, with a stand-in for systemctl. */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it } from "vitest";

const run = promisify(execFile);
const service = path.join(import.meta.dirname, "..");
let home: string;
let env: Record<string, string>;

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "taskview-install-"));
  const fake = path.join(home, "fake");
  await fs.mkdir(fake);
  // `restart` starts the installed service, and `disable` stops it.
  await fs.writeFile(
    path.join(fake, "systemctl"),
    `#!/bin/sh
echo "$*" >> "$HOME/systemctl.log"
case "$*" in
  *restart*|*disable*) [ ! -f "$HOME/pid" ] || kill "$(cat "$HOME/pid")" 2>/dev/null || true; rm -f "$HOME/pid" ;;
esac
case "$*" in
  *restart*) [ -n "\${FAKE_BROKEN:-}" ] || {
    setsid /usr/bin/node "$HOME/.local/lib/taskview/taskview-service.mjs" >"$HOME/service.log" 2>&1 &
    echo $! > "$HOME/pid"; } ;;
esac
`,
    { mode: 0o755 },
  );
  env = {
    HOME: home,
    TASKVIEW_NO_BUILD: "1",
    PATH: `${fake}:/usr/bin`,
    TASKVIEW_SOCKET: path.join(home, "run", "t.sock"),
    TASKVIEW_DATA_DIR: path.join(home, "data"),
    TASKVIEW_IMPORT_FROM: "",
  };
});
afterEach(async () => {
  const pid = Number(await fs.readFile(path.join(home, "pid"), "utf8").catch(() => ""));
  if (pid) {
    try {
      process.kill(pid);
    } catch {
      // It has stopped already.
    }
  }
  await fs.rm(home, { recursive: true, force: true, maxRetries: 5 });
});

const script = (name: string, args: string[] = [], more = {}) =>
  run(path.join(service, name), args, { env: { ...env, ...more } });
const command = (name: string, ...args: string[]) =>
  run(path.join(home, ".local/bin", name), args, { env, cwd: home });

it("installs, updates without losing the board, and uninstalls without deleting it", async () => {
  expect((await script("install")).stdout).toContain("is running");
  await command("taskview", "create", "Kept");
  await script("install");
  expect((await command("taskview", "list")).stdout).toContain("Kept");
  for (const agent of [".claude", ".agents"]) {
    const skill = path.join(home, agent, "skills/taskview/SKILL.md");
    expect(await fs.readFile(skill, "utf8")).toContain("name: taskview");
  }
  await script("uninstall");
  await expect(fs.lstat(path.join(home, ".local/bin/taskview"))).rejects.toThrow();
  await expect(fs.lstat(path.join(home, ".claude/skills/taskview"))).rejects.toThrow();
  expect(await fs.readFile(path.join(home, "data/board.json"), "utf8")).toContain("Kept");
}, 20_000);

it("takes the plugin's command and skill only when told to", async () => {
  const plugin = path.join(home, "plugin");
  await fs.mkdir(path.join(home, ".local/bin"), { recursive: true });
  await fs.mkdir(path.join(home, ".claude/skills"), { recursive: true });
  await fs.mkdir(plugin);
  const link = path.join(home, ".local/bin/taskview");
  await fs.symlink(plugin, link);
  await fs.symlink(plugin, path.join(home, ".claude/skills/taskview"));

  expect((await script("install")).stdout).toContain("--switch-agents");
  expect(await fs.readlink(link)).toBe(plugin);
  expect((await command("taskview-cli", "status")).stdout).toContain("is running");
  await script("install", ["--switch-agents"]);
  expect(await fs.readlink(link)).toContain(".local/lib/taskview");
  expect(await fs.readlink(path.join(home, ".claude/skills/taskview"))).toContain(".local/lib");
  expect((await fs.stat(plugin)).isDirectory()).toBe(true);
}, 20_000);

it("says so when the service does not start", async () => {
  await expect(script("install", [], { FAKE_BROKEN: "1" })).rejects.toMatchObject({
    stderr: expect.stringContaining("did not start"),
  });
}, 20_000);
