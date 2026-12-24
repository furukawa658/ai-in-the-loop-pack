import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { probePage } from "./cdp.js";
import { repairHtml } from "./repair.js";
import { diffReports, type A11yReport } from "./report.js";
import { scanHtml } from "./scanner.js";

const USAGE = "Usage: a11y-xray scan <file> | probe [--url <substr>] [--endpoint <url>] | repair <file> [--lang <tag>] [--dry-run] | diff <base.json> <target.json>";

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      lang: { type: "string" },
      url: { type: "string" },
      endpoint: { type: "string" },
      "dry-run": { type: "boolean" },
      "best-practice": { type: "boolean" }
    }
  });
  const [command, first, second] = positionals;
  const bestPractice = values["best-practice"] === true;
  const print = (value: unknown): void => { process.stdout.write(`${JSON.stringify(value, null, 2)}\n`); };
  if (command === "scan" && first) {
    const report = await scanHtml(first, { bestPractice });
    print(report);
    return report.summary.errorCount > 0 ? 1 : 0;
  }
  if (command === "probe") {
    const report = await probePage({ urlSubstr: values.url, cdpEndpoint: values.endpoint, bestPractice });
    print(report);
    return report.summary.errorCount > 0 ? 1 : 0;
  }
  if (command === "repair" && first) {
    const result = await repairHtml(first, { lang: values.lang, dryRun: values["dry-run"], bestPractice });
    print({ status: result.status, reason: result.reason, actions: result.actions });
    return result.status === "rejected" ? 1 : 0;
  }
  if (command === "diff" && first && second) {
    const read = async (file: string): Promise<A11yReport> => JSON.parse(await readFile(file, "utf8")) as A11yReport;
    const diff = diffReports(await read(first), await read(second));
    print(diff);
    return diff.rollbackRecommended ? 1 : 0;
  }
  process.stderr.write(`${USAGE}\n`);
  return 2;
}

main().then((code) => { process.exitCode = code; }, (error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
});
