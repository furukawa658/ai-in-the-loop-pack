import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.dirname(fileURLToPath(import.meta.url));
const crate = path.resolve(root, "..", "..", "crates", "rust-xray");
const hostTarget = `${process.platform}-${process.arch}`;
const target = process.env.RUST_XRAY_TARGET || hostTarget;
const executable = target.startsWith("win32-") ? "rust-xray.exe" : "rust-xray";
const binaryDirectory = path.join(root, "bin", target);
const binaryPath = path.join(binaryDirectory, executable);
const releaseBinary = path.join(crate, "target", "release", executable);

if (target === hostTarget && process.env.RUST_XRAY_USE_PREBUILT !== "1") {
  const cargo = spawnSync("cargo", ["build", "--release"], { cwd: crate, stdio: "inherit" });
  if (cargo.status !== 0) process.exit(cargo.status ?? 1);
  mkdirSync(binaryDirectory, { recursive: true });
  copyFileSync(releaseBinary, binaryPath);
}
if (!existsSync(binaryPath)) throw new Error(`RUST-X-RAY binary is missing for ${target}: ${binaryPath}`);
if (statSync(binaryPath).size > 5 * 1024 * 1024) throw new Error(`${executable} exceeds 5MB.`);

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
