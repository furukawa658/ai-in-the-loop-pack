import { collectPythonFiles, parsePythonModule } from "./parser.js";
import type { PythonModuleInfo } from "./types.js";

export interface PythonMapInput {
  rootDir: string;
  targetSubdir?: string;
  includePrivate?: boolean;
  format?: "compact" | "json";
  maxFiles?: number;
}

export interface PythonMapResult {
  summary: {
    files: number;
    totalLines: number;
    frameworks: string[];
    cycles: string[][];
    godFiles: Array<{ file: string; lines: number }>;
    parseErrors: number;
  };
  modules: PythonModuleInfo[];
  compactText: string;
}

function resolveInternalModule(current: string, target: string, known: Set<string>): string | undefined {
  if (target.startsWith(".")) {
    const dots = target.match(/^\.+/)?.[0].length ?? 0;
    const remainder = target.slice(dots);
    const parts = current.split(".");
    const base = parts.slice(0, Math.max(0, parts.length - dots));
    const candidate = [...base, ...(remainder ? remainder.split(".") : [])].join(".");
    if (known.has(candidate)) return candidate;
  }
  if (known.has(target)) return target;
  for (const candidate of known) {
    if (target.startsWith(`${candidate}.`)) return candidate;
  }
  return undefined;
}

function findCycles(graph: Map<string, Set<string>>): string[][] {
  const cycles: string[][] = [];
  const visited = new Set<string>();
  const stack: string[] = [];
  const active = new Set<string>();

  function visit(node: string): void {
    visited.add(node);
    stack.push(node);
    active.add(node);
    for (const next of graph.get(node) ?? []) {
      if (!visited.has(next)) visit(next);
      else if (active.has(next)) {
        const start = stack.indexOf(next);
        cycles.push([...stack.slice(start), next]);
      }
    }
    stack.pop();
    active.delete(node);
  }

  for (const node of graph.keys()) if (!visited.has(node)) visit(node);
  return cycles.sort((left, right) => left.join("/").localeCompare(right.join("/")));
}

function compactMap(result: PythonMapResult): string {
  const lines = [
    `# PY-MAP | files=${result.summary.files} | lines=${result.summary.totalLines} | frameworks=[${result.summary.frameworks.join(",")}]`
  ];
  if (result.summary.parseErrors > 0) lines.push(`! PARSE_ERRORS=${result.summary.parseErrors}`);
  if (result.summary.cycles.length > 0) {
    lines.push(`! CYCLES (${result.summary.cycles.length})`);
    for (const cycle of result.summary.cycles) lines.push(`  - ${cycle.join(" -> ")}`);
  }
  if (result.summary.godFiles.length > 0) {
    lines.push(`! GOD_FILES (>400L): ${result.summary.godFiles.map((item) => `${item.file}(${item.lines}L)`).join(", ")}`);
  }
  for (const module of result.modules) {
    lines.push(`## ${module.relPath} (${module.lineCount}L)`);
    if (module.symbols.length === 0) lines.push("  (no public symbols)");
    for (const symbol of module.symbols) lines.push(`  L${symbol.line}: ${symbol.signature}`);
  }
  return lines.join("\n");
}

export async function runPythonMap(input: PythonMapInput): Promise<PythonMapResult> {
  const files = await collectPythonFiles(input.rootDir, { maxFiles: input.maxFiles, targetSubdir: input.targetSubdir });
  const parsed = await Promise.all(files.map((file) => parsePythonModule(input.rootDir, file)));
  const modules = parsed.map((module) => ({
    ...module,
    symbols: input.includePrivate === true
      ? module.symbols
      : module.symbols.filter((symbol) => symbol.name.split(".").at(-1)?.startsWith("_") !== true || symbol.name.endsWith("__init__"))
  }));
  const known = new Set(parsed.map((module) => module.moduleName));
  const graph = new Map<string, Set<string>>();
  for (const module of parsed) {
    const dependencies = new Set<string>();
    for (const imported of module.imports) {
      if (imported.isFunctionScoped) continue;
      const resolved = resolveInternalModule(module.moduleName, imported.module, known);
      if (resolved && resolved !== module.moduleName) dependencies.add(resolved);
    }
    graph.set(module.moduleName, dependencies);
  }
  const frameworks = [...new Set(parsed.flatMap((module) => module.frameworks))].sort();
  const godFiles = parsed
    .filter((module) => module.lineCount > 400)
    .map((module) => ({ file: module.relPath, lines: module.lineCount }));
  const result: PythonMapResult = {
    summary: {
      files: parsed.length,
      totalLines: parsed.reduce((sum, module) => sum + module.lineCount, 0),
      frameworks,
      cycles: findCycles(graph),
      godFiles,
      parseErrors: parsed.reduce((sum, module) => sum + module.parseErrors.length, 0)
    },
    modules,
    compactText: ""
  };
  result.compactText = compactMap(result);
  return result;
}
