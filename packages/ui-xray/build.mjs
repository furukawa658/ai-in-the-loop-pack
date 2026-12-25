import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.dirname(fileURLToPath(import.meta.url));
const nativeRoot = path.join(root, "native");
const binaryDirectory = path.join(root, "bin", "win32-x64");
const binaryPath = path.join(binaryDirectory, "ui-xray.exe");
const releaseBinary = path.join(nativeRoot, "target", "release", "ui-xray.exe");
const maximumBinaryBytes = 5 * 1024 * 1024;

if (process.platform === "win32") {
  const cargo = spawnSync("cargo", ["build", "--release"], { cwd: nativeRoot, stdio: "inherit" });
  if (cargo.status !== 0) process.exit(cargo.status ?? 1);
  mkdirSync(binaryDirectory, { recursive: true });
  copyFileSync(releaseBinary, binaryPath);
}
if (!existsSync(binaryPath)) throw new Error(`Windows UI-X-RAY binary is missing: ${binaryPath}`);
const binaryBytes = statSync(binaryPath).size;
if (binaryBytes > maximumBinaryBytes) throw new Error(`ui-xray.exe exceeds 5MB: ${binaryBytes} bytes`);

const common = { bundle: true, platform: "node", target: "node22", format: "cjs", sourcemap: false, logLevel: "info" };
await Promise.all([
  build({ ...common, entryPoints: ["src/extension.ts"], outfile: "dist/extension.cjs", external: ["vscode"] }),
  build({ ...common, entryPoints: ["src/cli.ts"], outfile: "dist/cli.cjs", banner: { js: "#!/usr/bin/env node" } }),
  build({ ...common, entryPoints: ["src/mcp.ts"], outfile: "dist/mcp.cjs", banner: { js: "#!/usr/bin/env node" } })
]);
console.log(`UI-X-RAY native binary: ${(binaryBytes / 1024 / 1024).toFixed(2)} MB`);
