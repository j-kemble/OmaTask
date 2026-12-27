import { defineConfig } from "rolldown";

export default defineConfig(
  ["taskview-service", "taskview"].map((name) => ({
    input: { [name]: name === "taskview" ? "src/cli.ts" : "src/main.ts" },
    platform: "node",
    output: { dir: "dist", entryFileNames: "[name].mjs", format: "esm", codeSplitting: false },
  })),
);
