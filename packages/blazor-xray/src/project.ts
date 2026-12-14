import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { ArtifactUnit, ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { analyzeBlazorImpact, buildBlazorGraph } from "./graph.js";
import type { BlazorGraph, BlazorImpactResult, BlazorScanOptions } from "./model.js";
import { lineAndColumn, parseRazorFile } from "./parser.js";
import { isSupportedBlazorFile, scanBlazorContent } from "./scanner.js";

export interface BlazorProjectResult {
  rootPath: string;
  files: string[];
  graph: BlazorGraph;
  scan: ScanResult;
}

const IGNORED_DIRECTORIES = new Set(["bin", "obj", ".git", ".vs", "node_modules", "dist", "dist-ts", "Migrations"]);
const BUILTIN_INJECTS = new Set([
  "NavigationManager", "IJSRuntime", "ILogger", "IConfiguration", "IWebHostEnvironment", "IHostEnvironment",
  "IHttpClientFactory", "AuthenticationStateProvider", "IServiceProvider", "IServiceScopeFactory"
]);

function normalizeType(value: string): string {
  return value.trim().replace(/\?$/, "").replace(/<.*>$/, "").split(".").at(-1) ?? value.trim();
}

function hashSources(files: Array<{ source: string; filePath: string }>): string {
  return createHash("sha256").update(files.map((file) => `${file.filePath}\0${file.source}`).join("\n")).digest("hex");
}

export async function discoverBlazorProjectFiles(rootPath: string, maxFiles = 1000): Promise<string[]> {
  const root = path.resolve(rootPath);
  const files: string[] = [];
  async function visit(directory: string, depth = 0): Promise<void> {
    if (depth > 24 || files.length >= maxFiles) return;
    let entries;
    try { entries = await readdir(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (files.length >= maxFiles) break;
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRECTORIES.has(entry.name)) await visit(fullPath, depth + 1);
      } else if (entry.isFile() && isSupportedBlazorFile(entry.name)) {
        files.push(fullPath);
      }
    }
  }
  await visit(root);
  return files.sort();
}

function extractDiRegistrations(source: string): Set<string> {
  const registrations = new Set<string>();
  const regex = /\bAdd(?:Singleton|Scoped|Transient|DbContext|HttpClient)\s*(?:Factory)?\s*<\s*([^,>\s]+)(?:\s*,\s*([^>\s]+))?\s*>/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(source)) !== null) {
    const service = normalizeType(match[1] ?? "");
    const implementation = normalizeType(match[2] ?? match[1] ?? "");
    if (service) registrations.add(service);
    if (implementation) registrations.add(implementation);
  }
  for (const name of BUILTIN_INJECTS) registrations.add(name);
  return registrations;
}

function projectAnomaly(unitIndex: number, filePath: string, source: string, offset: number, code: string, message: string, remediationHint: string, evidence: Record<string, string | number | boolean | null>): XrayAnomaly {
  const position = lineAndColumn(source, offset);
  return {
    id: `${code}-${createHash("sha1").update(`${filePath}:${offset}:${message}`).digest("hex").slice(0, 10)}`,
    code,
    severity: "error",
    unitIndex,
    targetIds: [filePath],
    message,
    evidence,
    location: { ...position },
    remediationHint,
    review: { disposition: "ai_review", reason: remediationHint }
  };
}

export async function scanBlazorProject(rootPath: string, options: BlazorScanOptions = {}): Promise<BlazorProjectResult> {
  const root = path.resolve(rootPath);
  const rootInfo = await stat(root);
  if (!rootInfo.isDirectory()) throw new Error(`Blazor project root is not a directory: ${root}`);
  const discovered = await discoverBlazorProjectFiles(root, options.maxFiles ?? 1000);
  const entries: Array<{ filePath: string; source: string; codeBehindSource?: string }> = [];
  for (const filePath of discovered) {
    const information = await stat(filePath);
    if (information.size > (options.maxBytes ?? 4 * 1024 * 1024)) continue;
    entries.push({ filePath, source: await readFile(filePath, "utf8") });
  }
  const entryByPath = new Map(entries.map((entry) => [entry.filePath, entry]));
  for (const entry of entries) {
    if (!entry.filePath.toLowerCase().endsWith(".razor")) continue;
    entry.codeBehindSource = entryByPath.get(`${entry.filePath}.cs`)?.source;
  }

  const units: ArtifactUnit[] = [];
  const fileUnits = new Map<string, number>();
  const anomalies: XrayAnomaly[] = [];
  for (const entry of entries) {
    const unitIndex = units.length;
    const relative = path.relative(root, entry.filePath);
    units.push({ index: unitIndex, name: relative, hidden: false, sourcePath: entry.filePath, shapes: [] });
    fileUnits.set(entry.filePath, unitIndex);
    const result = scanBlazorContent(entry.filePath, entry.source, options);
    anomalies.push(...result.anomalies.map((item) => ({ ...item, unitIndex, targetIds: [relative] })));
  }

  const program = entries.find((entry) => path.basename(entry.filePath).toLowerCase() === "program.cs");
  const registrations = extractDiRegistrations(program?.source ?? "");
  for (const entry of entries.filter((item) => item.filePath.toLowerCase().endsWith(".razor"))) {
    const parsed = parseRazorFile(entry.filePath, entry.source, `${entry.filePath}.cs`, entry.codeBehindSource);
    for (const inject of parsed.injects) {
      const normalized = normalizeType(inject.type);
      if (!normalized || registrations.has(normalized) || BUILTIN_INJECTS.has(normalized)) continue;
      const directive = parsed.directives.find((item) => item.name === "inject" && item.line === inject.line);
      anomalies.push(projectAnomaly(
        fileUnits.get(entry.filePath) ?? 0,
        path.relative(root, entry.filePath),
        entry.source,
        directive?.offset ?? 0,
        "BLZ-013",
        `${inject.type} is injected but no matching registration was found in Program.cs.`,
        `Register ${inject.type} with the intended lifetime in Program.cs.`,
        { injectedType: inject.type, programPath: program ? path.relative(root, program.filePath) : null }
      ));
    }

    const codeBehind = entryByPath.get(`${entry.filePath}.cs`);
    if (!codeBehind) continue;
    for (const route of parsed.routes) {
      const routeParameter = /\{([A-Za-z0-9_]+):([A-Za-z0-9_]+)\}/.exec(route);
      if (!routeParameter) continue;
      const parameter = /\[Parameter\](?:\s*\[[^\]]+\])*\s*(?:public|private|protected|internal)?\s*([A-Za-z0-9_<>,?.\[\]]+)\s+([A-Za-z0-9_]+)\s*\{[^}]*\}/g;
      let match: RegExpExecArray | null;
      while ((match = parameter.exec(codeBehind.source)) !== null) {
        if ((match[2] ?? "").toLowerCase() !== routeParameter[1]?.toLowerCase()) continue;
        const propertyType = match[1] ?? "";
        const constraint = routeParameter[2] ?? "";
        const actual = /\bint\??$/.test(propertyType) ? "int" : /\bGuid\??$/.test(propertyType) ? "guid" : null;
        if (actual === constraint) continue;
        anomalies.push(projectAnomaly(
          fileUnits.get(codeBehind.filePath) ?? 0,
          path.relative(root, codeBehind.filePath),
          codeBehind.source,
          match.index,
          "BLZ-016",
          `Route parameter ${routeParameter[1]} has constraint ${constraint}, but [Parameter] ${match[2]} is ${propertyType}.`,
          `Align the ${match[2]} property type with the route constraint.`,
          { parameter: match[2] ?? null, routeConstraint: constraint, propertyType }
        ));
      }
    }
  }

  anomalies.sort((left, right) => left.unitIndex - right.unitIndex || (left.location?.line ?? 0) - (right.location?.line ?? 0) || left.code.localeCompare(right.code));
  const graph = buildBlazorGraph(root, entries);
  const targetHash = hashSources(entries);
  const scan: ScanResult = {
    schemaVersion: "1.0.0",
    scanId: `blazor-project-${targetHash.slice(0, 16)}`,
    domain: "blazor-project",
    provider: "BLAZOR-X-RAY",
    targetPath: root,
    targetHash,
    scannedAt: new Date().toISOString(),
    summary: {
      targetCount: units.length,
      errorCount: anomalies.filter((item) => item.severity === "error").length,
      warningCount: anomalies.filter((item) => item.severity === "warning").length,
      infoCount: anomalies.filter((item) => item.severity === "info").length
    },
    units,
    anomalies
  };
  return { rootPath: root, files: entries.map((entry) => entry.filePath), graph, scan };
}

export async function inspectBlazorMap(rootPath: string, options: BlazorScanOptions = {}): Promise<BlazorGraph> {
  return (await scanBlazorProject(rootPath, options)).graph;
}

export async function inspectBlazorImpact(rootPath: string, component: string, options: BlazorScanOptions = {}): Promise<BlazorImpactResult> {
  return analyzeBlazorImpact((await scanBlazorProject(rootPath, options)).graph, component);
}
