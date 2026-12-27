import { execFileSync } from "node:child_process";
import path from "node:path";

/** The CLI and installer tests run what is in dist/, so it is built once, before any of them. */
export default function build(): void {
  execFileSync("npx", ["rolldown", "-c"], { cwd: path.join(import.meta.dirname, "..") });
}
