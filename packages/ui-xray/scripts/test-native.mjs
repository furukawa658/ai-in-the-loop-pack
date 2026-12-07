import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "win32") {
  console.log("UI-X-RAY native tests skipped on non-Windows host");
  process.exit(0);
}
const nativeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "native");
const result = spawnSync("cargo", ["test"], { cwd: nativeRoot, stdio: "inherit" });
process.exit(result.status ?? 1);
