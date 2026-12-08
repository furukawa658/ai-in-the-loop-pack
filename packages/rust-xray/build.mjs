import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.dirname(fileURLToPath(import.meta.url));
const crate = path.resolve(root, "..", "..", "crates", "rust-xray");
const binaryDirectory = path.join(root, "bin", "win32-x64");
const binaryPath = path.join(binaryDirectory, "rust-xray.exe");
const executable = process.platform === "win32" ? "rust-xray.exe" : "rust-xray";
const releaseBinary = path.join(crate, "target", "release", executable);

const cargo = spawnSync("cargo", ["build", "--release"], { cwd: crate, stdio: "inherit" });
if (cargo.status !== 0) process.exit(cargo.status ?? 1);
if (process.platform === "win32") {
  mkdirSync(binaryDirectory, { recursive: true });
  copyFileSync(releaseBinary, binaryPath);
}
if (!existsSync(binaryPath)) throw new Error(`Windows Rust-X-RAY binary is missing: ${binaryPath}`);
if (statSync(binaryPath).size > 5 * 1024 * 1024) throw new Error("rust-xray.exe exceeds 5MB.");

const common = {
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  sourcemap: false,
  logLevel: "info"
};

await Promise.all([
  build({ ...common, entryPoints: ["src/extension.ts"], outfile: "dist/extension.cjs", external: ["vscode"] }),
  build({ ...common, entryPoints: ["src/cli.ts"], outfile: "dist/cli.cjs", banner: { js: "#!/usr/bin/env node" } }),
  build({ ...common, entryPoints: ["src/mcp.ts"], outfile: "dist/mcp.cjs" })
]);
