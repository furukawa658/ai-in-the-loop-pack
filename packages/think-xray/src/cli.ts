import path from "node:path";
import { healThink } from "./heal.js";
import { scanThink } from "./scanner.js";

function targetPath(): string {
  return path.resolve(process.argv[3] ?? process.cwd());
}

function usage(): never {
  console.error("Usage: think-xray <scan|heal> [workspace]");
  process.exitCode = 1;
  throw new Error("invalid command");
}

const command = process.argv[2] ?? "scan";
try {
  if (command === "scan") {
    process.stdout.write(`${JSON.stringify(scanThink(targetPath()), null, 2)}\n`);
  } else if (command === "heal") {
    process.stdout.write(`${JSON.stringify(healThink(targetPath()), null, 2)}\n`);
  } else {
    usage();
  }
} catch (error: unknown) {
  if (error instanceof Error && error.message !== "invalid command") console.error(error.message);
  process.exitCode = 1;
}
