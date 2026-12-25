#!/usr/bin/env node
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { traceContractImpact } from "./trace.js";

const USAGE = `contract-impact - trace an OpenAPI change to Zod, TypeScript, form controls, and A11Y findings

Usage:
  contract-impact --base <old.yaml> --head <new.yaml> --project <dir> [--html <page.html>]... [--ui-scan <scan.json>] [--out <report.json>]
`;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      base: { type: "string" },
      head: { type: "string" },
      project: { type: "string" },
      html: { type: "string", multiple: true },
      "ui-scan": { type: "string" },
      out: { type: "string" },
      help: { type: "boolean", short: "h" }
    }
  });
  if (values.help || !values.base || !values.head || !values.project) {
    process.stdout.write(USAGE);
    if (!values.help) process.exitCode = 2;
    return;
  }
  const report = await traceContractImpact({
    base: values.base,
    head: values.head,
    project: values.project,
    ...(values.html ? { html: values.html } : {}),
    ...(values["ui-scan"] ? { uiScan: values["ui-scan"] } : {})
  });
  const output = `${JSON.stringify(report, null, 2)}\n`;
  if (values.out) await writeFile(path.resolve(values.out), output, "utf8");
  else process.stdout.write(output);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
});
