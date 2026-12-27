import { defineConfig } from "rolldown";

export default defineConfig(
  ["taskview-service", "taskview"].map((name) => ({
    input: { [name]: name === "taskview" ? "src/cli.ts" : "src/main.ts" },
    platform: "node",
    output: {
      dir: "dist",
      entryFileNames: "[name].mjs",
      format: "esm",
      codeSplitting: false,
      // `node` on the PATH can be a version manager's shim, which a service cannot rely on.
      banner: "#!/usr/bin/node",
    },
  })),
);
