import { build } from "esbuild";

const common = {
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  sourcemap: false,
  logLevel: "info"
};

await Promise.all([
  build({
    ...common,
    entryPoints: ["src/extension.ts"],
    outfile: "dist/extension.cjs",
    external: ["vscode"]
  }),
  build({
    ...common,
    entryPoints: ["src/mcp.ts"],
    outfile: "dist/mcp.cjs"
  }),
  build({
    ...common,
    entryPoints: ["src/cli.ts"],
    outfile: "dist/cli.cjs",
    banner: { js: "#!/usr/bin/env node" }
  })
]);
