import { readFile } from "node:fs/promises";
import { diffReports } from "./diff.js";
import { healTypescript } from "./heal.js";
import { impactTypescript } from "./impact.js";
import { mapTypescript } from "./map.js";
import { scanTypescript } from "./scanner.js";

const usage = `Usage:
  typescript-xray map [directory]
  typescript-xray impact <directory> <file> <symbol>
  typescript-xray scan [directory]
  typescript-xray heal [directory] [--dry-run]
  typescript-xray diff <base-report.json> <target-report.json>`;

const positionals: Record<string, number> = { map: 1, scan: 1, heal: 1, impact: 3, diff: 2 };

async function main(): Promise<void> {
  const [command = "", ...rest] = process.argv.slice(2);
  const args = rest.filter((item) => !(command === "heal" && item === "--dry-run"));
  if (args.some((item) => item.startsWith("-")) || args.length > (positionals[command] ?? 0)) {
    process.stderr.write(`${usage}\n`);
    process.exitCode = 2;
    return;
  }
  const [first = ".", second, third] = args;
  const print = (value: unknown): void => { process.stdout.write(`${JSON.stringify(value, null, 2)}\n`); };
  if (command === "map") print(mapTypescript(first));
  else if (command === "scan") print(scanTypescript(first));
  else if (command === "heal") print(await healTypescript(first, { dryRun: rest.includes("--dry-run") }));
  else if (command === "impact" && second && third) print(impactTypescript(first, second, third));
  else if (command === "diff" && second) {
    print(diffReports(JSON.parse(await readFile(first, "utf8")), JSON.parse(await readFile(second, "utf8"))));
  } else {
    process.stderr.write(`${usage}\n`);
    process.exitCode = 2;
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
