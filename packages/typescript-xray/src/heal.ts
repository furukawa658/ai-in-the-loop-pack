import { readFile, writeFile } from "node:fs/promises";
import { diffReports, type TypescriptDiff } from "./diff.js";
import { sha256 } from "./project.js";
import { scanTypescript } from "./scanner.js";
import type { TextEdit, TypescriptReport } from "./types.js";

export interface HealOptions {
  dryRun?: boolean;
  expectedHash?: string;
}

export interface HealResult {
  status: "applied" | "planned" | "no_change" | "rejected" | "rolled_back";
  reason: string;
  files: string[];
  edits: TextEdit[];
  diff?: TypescriptDiff;
  after: TypescriptReport;
}

function collect(report: TypescriptReport): TextEdit[] {
  const unique = new Map<string, TextEdit>();
  for (const patch of report.anomalies.flatMap((item) => item.suggestedPatches ?? [])) {
    const item = patch.arguments as unknown as TextEdit;
    unique.set(`${item.file}:${item.start}:${item.end}`, item);
  }
  return [...unique.values()].sort((left, right) => left.file === right.file ? right.start - left.start : left.file < right.file ? -1 : 1);
}

export async function healTypescript(target: string, options: HealOptions = {}): Promise<HealResult> {
  const before = scanTypescript(target);
  const edits = collect(before);
  const files = [...new Set(edits.map((item) => item.file))];
  const result = (status: HealResult["status"], reason: string, after = before, diff?: TypescriptDiff): HealResult =>
    ({ status, reason, files, edits, diff, after });

  if (options.expectedHash && options.expectedHash !== before.targetHash) return result("rejected", "The project changed since the expected hash was taken. Scan again.");
  if (edits.length === 0) return result("no_change", "No finding has a safe automatic repair.");
  if (options.dryRun) return result("planned", "Dry run; no file was written.");

  const originals = new Map<string, Buffer>();
  for (const file of files) {
    const bytes = await readFile(file);
    if (sha256(bytes) !== edits.find((item) => item.file === file)?.fileHash) return result("rejected", `The file changed during repair: ${file}`);
    originals.set(file, bytes);
  }

  const restore = async (): Promise<void> => {
    for (const [file, bytes] of originals) await writeFile(file, bytes);
  };
  try {
    for (const file of files) {
      let text = (originals.get(file) as Buffer).toString("utf8");
      for (const item of edits.filter((candidate) => candidate.file === file)) {
        text = `${text.slice(0, item.start)}${item.replacement}${text.slice(item.end)}`;
      }
      await writeFile(file, text, "utf8");
    }
    const after = scanTypescript(target);
    const diff = diffReports(before, after);
    // Breaking part of a cycle leaves a smaller cycle with a new identity, which is progress.
    diff.regressed = diff.regressed.filter((item) => !(item.code === "TS-001" && before.anomalies.some((previous) =>
      previous.code === "TS-001" && (item.evidence.members as string[]).every((member) => (previous.evidence.members as string[]).includes(member)))));
    if (diff.regressed.length > 0 || diff.apiDrift.removed.length > 0 || diff.apiDrift.changed.length > 0) {
      await restore();
      return result("rolled_back", "The rescan showed a regression, so every file was restored.", before, diff);
    }
    return result("applied", `Applied ${edits.length} edit(s); ${diff.resolved.length} finding(s) resolved.`, after, diff);
  } catch (error: unknown) {
    await restore();
    throw error;
  }
}
