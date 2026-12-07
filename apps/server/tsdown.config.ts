import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/bin.ts"],
  format: ["esm", "cjs"],
  checks: {
    legacyCjs: false,
  },
  outDir: "dist",
  sourcemap: true,
  // V8 keeps every loaded module's source resident, so a smaller bundle uses less idle memory.
  minify: true,
  // Keeps function names for Effect spans and stack traces.
  outputOptions: { keepNames: true },
  clean: true,
  noExternal: (id) => id.startsWith("@piedpiper/"),
  inlineOnly: false,
  banner: {
    js: "#!/usr/bin/env node\n",
  },
});
