import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

const common = { absWorkingDir: root, bundle: true, minify: true, platform: "node", target: "node22", format: "cjs", sourcemap: false, logLevel: "info" };

await Promise.all([
  build({ ...common, entryPoints: ["src/extension.ts"], outfile: "dist/extension.cjs", external: ["vscode"] }),
  build({ ...common, entryPoints: ["src/cli.ts"], outfile: "dist/cli.cjs", banner: { js: "#!/usr/bin/env node" } }),
  build({ ...common, entryPoints: ["src/mcp.ts"], outfile: "dist/mcp.cjs" })
]);

const typescript = path.dirname(require.resolve("typescript/package.json"));
const notices = ["LICENSE.txt", "ThirdPartyNoticeText.txt"].map((file) => readFileSync(path.join(typescript, file), "utf8"));
writeFileSync(path.join(root, "dist", "THIRD_PARTY_NOTICES.txt"), `## typescript ${require("typescript/package.json").version}\n\n${notices.join("\n\n")}\n`);
