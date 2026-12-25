import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { ScanResult } from "@ai-in-the-loop/xray-core";
import { BuildContext, parseIgnoreFile, type IgnoreRule } from "./context.js";
import { parseDockerfile } from "./parser.js";
import { evaluateDockerfile } from "./rules.js";

export interface DockerScanOptions {
  /** Directories that the Dockerfile and its build context must stay inside. Empty means no boundary. */
  allowedRoots?: string[];
  /** Build context directory. Defaults to the directory that contains the Dockerfile. */
  contextPath?: string;
  maxBytes?: number;
}

export interface DockerWorkspaceScan {
  workspaceRoot: string;
  discoveredCount: number;
  scannedCount: number;
  limited: boolean;
  results: ScanResult[];
  skipped: Array<{ filePath: string; reason: string }>;
}

export const DEFAULT_MAX_BYTES = 1024 * 1024;
export const DEFAULT_MAX_FILES = 50;
const MAX_DEPTH = 12;
const IGNORED_DIRECTORIES = new Set([".git", ".hg", ".svn", "node_modules", "vendor", "dist", "dist-ts", "build", "out", "target", "bin", "obj", ".venv", "venv", "__pycache__"]);

export function isDockerfileName(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.endsWith(".dockerignore")) return false;
  return /^(?:dockerfile|containerfile)(?:\..+)?$/.test(lower) || lower.endsWith(".dockerfile");
}

/** Resolves symlinks first so that a link cannot move the target outside the allowed roots. */
export async function assertInsideRoots(roots: string[], target: string, label: string): Promise<void> {
  if (roots.length === 0) return;
  const realTarget = await realpath(target);
  for (const root of roots) {
    let realRoot: string;
    try {
      realRoot = await realpath(path.resolve(root));
    } catch {
      continue;
    }
    const relative = path.relative(realRoot, realTarget);
    if (relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))) return;
  }
  throw new Error(`DOCKERX_BOUNDARY: ${label} is outside the workspace root: ${target}`);
}

async function loadIgnoreRules(dockerfilePath: string, contextRoot: string): Promise<{ rules: IgnoreRule[]; source?: string }> {
  // A Dockerfile-specific ignore file takes precedence over the one at the context root.
  for (const candidate of [`${dockerfilePath}.dockerignore`, path.join(contextRoot, ".dockerignore")]) {
    try {
      const bytes = await readFile(candidate);
      if (bytes.byteLength > DEFAULT_MAX_BYTES) continue;
      return { rules: parseIgnoreFile(bytes.toString("utf8")), source: candidate };
    } catch {
      continue;
    }
  }
  return { rules: [] };
}

export async function scanDockerfile(filePath: string, options: DockerScanOptions = {}): Promise<ScanResult> {
  if (!filePath) throw new Error("filePath is required.");
  const roots = options.allowedRoots ?? [];
  const absolute = path.resolve(filePath);
  const info = await stat(absolute);
  if (!info.isFile()) throw new Error(`DOCKER-X-RAY requires a Dockerfile, not a directory: ${absolute}`);
  await assertInsideRoots(roots, absolute, "Dockerfile");
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  if (info.size > maxBytes) throw new Error(`Dockerfile size ${info.size} exceeds the ${maxBytes}-byte limit: ${absolute}`);
  const contextRoot = path.resolve(options.contextPath ?? path.dirname(absolute));
  if (!(await stat(contextRoot)).isDirectory()) throw new Error(`Build context is not a directory: ${contextRoot}`);
  await assertInsideRoots(roots, contextRoot, "Build context");

  const bytes = await readFile(absolute);
  const parsed = parseDockerfile(bytes.toString("utf8"));
  const ignore = await loadIgnoreRules(absolute, contextRoot);
  const { anomalies, stages } = await evaluateDockerfile(absolute, parsed, new BuildContext(contextRoot, ignore.rules));
  return {
    schemaVersion: "1.0.0",
    scanId: randomUUID(),
    domain: "dockerfile",
    provider: "DOCKER-X-RAY",
    targetPath: absolute,
    targetHash: createHash("sha256").update(bytes).digest("hex"),
    scannedAt: new Date().toISOString(),
    summary: {
      targetCount: 1,
      errorCount: anomalies.filter((item) => item.severity === "error").length,
      warningCount: anomalies.filter((item) => item.severity === "warning").length,
      infoCount: anomalies.filter((item) => item.severity === "info").length
    },
    units: [{
      index: 0,
      name: path.basename(absolute),
      hidden: false,
      sourcePath: absolute,
      metrics: {
        contextRoot,
        ignoreFile: ignore.source ?? null,
        stageCount: stages.length,
        instructionCount: parsed.instructions.length
      },
      shapes: stages.map((stage) => ({
        id: `stage-${stage.index}`,
        name: stage.alias ?? String(stage.index),
        kind: "other" as const,
        unitIndex: 0,
        box: { x: 0, y: stage.index, w: 1, h: 1 },
        metrics: {
          line: stage.line,
          base: stage.base,
          resolvedBase: stage.resolvedBase,
          baseKind: stage.baseKind,
          pin: stage.pin,
          instructionCount: stage.instructionCount
        }
      }))
    }],
    anomalies
  };
}

export async function discoverDockerfiles(root: string, maxFiles = DEFAULT_MAX_FILES): Promise<{ files: string[]; limited: boolean }> {
  const files: string[] = [];
  let limited = false;
  async function visit(directory: string, depth: number): Promise<void> {
    if (depth > MAX_DEPTH) {
      limited = true;
      return;
    }
    const entries = (await readdir(directory, { withFileTypes: true })).sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.isFile() && isDockerfileName(entry.name)) {
        if (files.length >= maxFiles) {
          limited = true;
          return;
        }
        files.push(path.join(directory, entry.name));
      }
    }
    for (const entry of entries) {
      if (limited) return;
      if (entry.isDirectory() && !IGNORED_DIRECTORIES.has(entry.name)) await visit(path.join(directory, entry.name), depth + 1);
    }
  }
  await visit(path.resolve(root), 0);
  return { files, limited };
}

export async function scanDockerWorkspace(workspaceRoot: string, options: { maxFiles?: number; maxBytes?: number; allowedRoots?: string[] } = {}): Promise<DockerWorkspaceScan> {
  const root = path.resolve(workspaceRoot);
  if (!(await stat(root)).isDirectory()) throw new Error(`Workspace root is not a directory: ${root}`);
  await assertInsideRoots(options.allowedRoots ?? [], root, "Workspace root");
  const maxFiles = Math.max(1, Math.min(200, options.maxFiles ?? DEFAULT_MAX_FILES));
  const { files, limited } = await discoverDockerfiles(root, maxFiles);
  const results: ScanResult[] = [];
  const skipped: DockerWorkspaceScan["skipped"] = [];
  for (const file of files) {
    try {
      results.push(await scanDockerfile(file, { allowedRoots: [root], maxBytes: options.maxBytes }));
    } catch (error: unknown) {
      skipped.push({ filePath: file, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { workspaceRoot: root, discoveredCount: files.length, scannedCount: results.length, limited, results, skipped };
}
