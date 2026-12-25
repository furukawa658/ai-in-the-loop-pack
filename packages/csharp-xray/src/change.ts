import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { ScanResult } from "@ai-in-the-loop/xray-core";
import { scanCsharpProject } from "./project.js";

const execFileAsync = promisify(execFile);

export interface CsharpChangeVerification {
  baseRef: string;
  changedFiles: string[];
  changedLines: Record<string, number[]>;
  scan: ScanResult;
}

function validateBaseRef(baseRef: string): string {
  const normalized = baseRef.trim();
  if (!normalized || normalized.startsWith("-") || /[\r\n\0]/.test(normalized)) {
    throw new Error("baseRef must be a valid Git revision.");
  }
  return normalized;
}

function unquoteGitPath(raw: string): string {
  if (!raw.startsWith('"')) return raw;
  return JSON.parse(raw) as string;
}

async function trackedChanges(root: string, baseRef: string): Promise<Map<string, Set<number>>> {
  const changed = new Map<string, Set<number>>();
  const { stdout } = await execFileAsync("git", ["diff", "--unified=0", "--no-color", "--no-renames", baseRef, "--", "*.cs", "**/*.cs"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024
  });
  let currentFile: string | undefined;
  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith("+++ b/")) {
      currentFile = unquoteGitPath(line.slice(6));
      if (!changed.has(currentFile)) changed.set(currentFile, new Set());
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!hunk || !currentFile) continue;
    const start = Number(hunk[1]);
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
    for (let offset = 0; offset < count; offset += 1) changed.get(currentFile)?.add(start + offset);
  }
  return changed;
}

async function untrackedFiles(root: string): Promise<Map<string, Set<number>>> {
  const changed = new Map<string, Set<number>>();
  const { stdout } = await execFileAsync("git", ["ls-files", "--others", "--exclude-standard", "--", "*.cs", "**/*.cs"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024
  });
  for (const raw of stdout.split(/\r?\n/).filter(Boolean)) {
    const relative = unquoteGitPath(raw);
    const content = await readFile(path.join(root, relative), "utf8");
    const lineCount = content.length === 0 ? 0 : content.split(/\r\n|\r|\n/).length - (/[\r\n]$/.test(content) ? 1 : 0);
    changed.set(relative, new Set(Array.from({ length: lineCount }, (_, index) => index + 1)));
  }
  return changed;
}

export async function verifyCsharpChange(rootPath: string, baseRef = "HEAD"): Promise<CsharpChangeVerification> {
  const root = path.resolve(rootPath);
  const validatedBase = validateBaseRef(baseRef);
  const changes = await trackedChanges(root, validatedBase);
  for (const [file, lines] of await untrackedFiles(root)) {
    const existing = changes.get(file) ?? new Set<number>();
    for (const line of lines) existing.add(line);
    changes.set(file, existing);
  }
  const project = await scanCsharpProject(root);
  const scan = project.scan;
  const introduced = scan.anomalies.filter((anomaly) => {
    const file = scan.units[anomaly.unitIndex]?.name?.split(path.sep).join("/");
    const line = anomaly.location?.line ?? 0;
    return Boolean(file && changes.get(file)?.has(line));
  });
  const changedLines = Object.fromEntries([...changes.entries()]
    .map(([file, lines]) => [file.split(path.sep).join("/"), [...lines].sort((left, right) => left - right)]));
  return {
    baseRef: validatedBase,
    changedFiles: Object.keys(changedLines),
    changedLines,
    scan: {
      ...scan,
      anomalies: introduced,
      summary: {
        ...scan.summary,
        errorCount: introduced.filter((item) => item.severity === "error").length,
        warningCount: introduced.filter((item) => item.severity === "warning").length,
        infoCount: introduced.filter((item) => item.severity === "info").length
      }
    }
  };
}
