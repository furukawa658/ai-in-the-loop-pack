import { copyFile, mkdir } from "node:fs/promises";
import { build } from "esbuild";

await mkdir("dist/native", { recursive: true });
await copyFile(
  "rust-core/target/wasm32-unknown-unknown/release/slidex_ray_native.wasm",
  "dist/native/slidex-ray-native.wasm"
);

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
