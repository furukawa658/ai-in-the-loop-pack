import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { ArtifactUnit, ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";
import type { CsharpScanOptions } from "./model.js";
import { analyzeWithRoslyn, resolvedPathKey } from "./roslyn.js";
import { findMatchingBrace, isSupportedCsharpFile, lineAndColumn, maskCommentsAndLiterals, mergeRoslynFindings, scanCsharpContent } from "./scanner.js";

export type DiLifetime = "Singleton" | "Scoped" | "Transient";

export interface CsharpDiRegistration {
  serviceType: string;
  implementationType: string;
  lifetime: DiLifetime;
  filePath: string;
  line: number;
}

export interface CsharpClassNode {
  className: string;
  interfaces: string[];
  constructorParams: Array<{ type: string; name: string; line: number; offset: number }>;
  filePath: string;
  line: number;
  offset: number;
}

export interface CsharpProjectResult {
  rootPath: string;
  files: string[];
  registrations: CsharpDiRegistration[];
  classes: CsharpClassNode[];
  scan: ScanResult;
}

const IGNORED_DIRECTORIES = new Set(["bin", "obj", ".git", ".vs", "node_modules", "Migrations", "dist", "dist-ts"]);
const BUILTIN_DI_TYPES = new Set([
  "ILogger", "IConfiguration", "IWebHostEnvironment", "IHostEnvironment", "IHttpClientFactory",
  "IMemoryCache", "IDistributedCache", "IHttpContextAccessor", "IServiceProvider", "IServiceScopeFactory", "IHostApplicationLifetime",
  "IHostLifetime", "IHost", "DbContextOptions", "TimeProvider", "HttpContext", "CancellationToken", "LinkGenerator", "IOptions", "IOptionsSnapshot", "IOptionsMonitor"
]);

function normalizeType(raw: string): string {
  return raw.trim().replace(/\?$/, "").replace(/<.*>$/, "").split(".").at(-1) ?? raw.trim();
}

function line(source: string, offset: number): number {
  return lineAndColumn(source, offset).line;
}

function splitParameters(value: string): string[] {
  const parameters: string[] = [];
  let start = 0;
  let angle = 0;
  let bracket = 0;
  let paren = 0;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (char === "<") angle += 1;
    else if (char === ">") angle = Math.max(0, angle - 1);
    else if (char === "[") bracket += 1;
    else if (char === "]") bracket = Math.max(0, bracket - 1);
    else if (char === "(") paren += 1;
    else if (char === ")") paren = Math.max(0, paren - 1);
    else if (char === "," && angle === 0 && bracket === 0 && paren === 0) {
      parameters.push(value.slice(start, index));
      start = index + 1;
    }
  }
  parameters.push(value.slice(start));
  return parameters;
}

function parseParameters(value: string, source: string, offset: number): Array<{ type: string; name: string; line: number; offset: number }> {
  const parameters: Array<{ type: string; name: string; line: number; offset: number }> = [];
  let searchOffset = 0;
  for (const raw of splitParameters(value)) {
    const relativeOffset = Math.max(searchOffset, value.indexOf(raw, searchOffset));
    searchOffset = relativeOffset + raw.length;
    const cleaned = raw.replace(/\[[^\]]+\]/g, "").replace(/=.*$/, "").trim();
    if (!cleaned) continue;
    const tokens = cleaned.split(/\s+/);
    if (tokens.length < 2) continue;
    const parameterOffset = offset + relativeOffset;
    parameters.push({ type: normalizeType(tokens.at(-2) ?? ""), name: tokens.at(-1) ?? "", line: line(source, parameterOffset), offset: parameterOffset });
  }
  return parameters;
}

export async function discoverCsharpProjectFiles(rootPath: string, maxFiles = 1000): Promise<string[]> {
  const root = path.resolve(rootPath);
  const files: string[] = [];
  async function visit(directory: string, depth = 0): Promise<void> {
    if (depth > 24 || files.length >= maxFiles) return;
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= maxFiles) break;
      if (entry.isDirectory()) {
        if (!IGNORED_DIRECTORIES.has(entry.name)) await visit(path.join(directory, entry.name), depth + 1);
      } else if (entry.isFile() && isSupportedCsharpFile(entry.name)) {
        files.push(path.join(directory, entry.name));
      }
    }
  }
  await visit(root);
  return files.sort();
}

export function extractDiRegistrations(filePath: string, source: string): CsharpDiRegistration[] {
  const masked = maskCommentsAndLiterals(source);
  const registrations: CsharpDiRegistration[] = [];
  let match: RegExpExecArray | null;
  const generic = /\bAdd(Singleton|Scoped|Transient)\s*<\s*([^,>\s]+)(?:\s*,\s*([^>\s]+))?\s*>/g;
  while ((match = generic.exec(masked)) !== null) {
    registrations.push({
      serviceType: normalizeType(match[2] ?? ""), implementationType: normalizeType(match[3] ?? match[2] ?? ""),
      lifetime: match[1] as DiLifetime, filePath: path.resolve(filePath), line: line(source, match.index)
    });
  }
  const dbContext = /\bAddDbContext(Factory)?\s*<\s*([^>\s]+)\s*>/g;
  while ((match = dbContext.exec(masked)) !== null) {
    const name = normalizeType(match[2] ?? "");
    registrations.push({ serviceType: name, implementationType: name, lifetime: match[1] ? "Singleton" : "Scoped", filePath: path.resolve(filePath), line: line(source, match.index) });
  }
  const httpClient = /\bAddHttpClient\s*<\s*([^,>\s]+)(?:\s*,\s*([^>\s]+))?\s*>/g;
  while ((match = httpClient.exec(masked)) !== null) {
    registrations.push({
      serviceType: normalizeType(match[1] ?? ""), implementationType: normalizeType(match[2] ?? match[1] ?? ""),
      lifetime: "Transient", filePath: path.resolve(filePath), line: line(source, match.index)
    });
  }
  return registrations;
}

export function extractCsharpClasses(filePath: string, source: string): CsharpClassNode[] {
  const masked = maskCommentsAndLiterals(source);
  const classes: CsharpClassNode[] = [];
  const classRegex = /\b(?:public|internal|sealed|abstract|partial|\s)+class\s+([A-Za-z0-9_]+)(?:\s*\(([^)]*)\))?(?:\s*:\s*([^{]+))?\s*\{/g;
  let classMatch: RegExpExecArray | null;
  while ((classMatch = classRegex.exec(masked)) !== null) {
    const className = classMatch[1] ?? "";
    const openBrace = classMatch.index + classMatch[0].lastIndexOf("{");
    const bodyEnd = findMatchingBrace(source, openBrace);
    const primaryOffset = classMatch.index + classMatch[0].indexOf(classMatch[2] ?? "");
    const primary = parseParameters(classMatch[2] ?? "", source, primaryOffset);
    const interfaces = (classMatch[3] ?? "").split(",").map(normalizeType).filter((value) => /^I[A-Z]/.test(value));
    const body = source.slice(openBrace, bodyEnd);
    const constructor = new RegExp(`\\b(?:public|internal|protected|private)\\s+${className}\\s*\\(([^)]*)\\)`, "g");
    let constructorMatch: RegExpExecArray | null;
    const constructorParams = [...primary];
    while ((constructorMatch = constructor.exec(body)) !== null) {
      const parameterOffset = openBrace + constructorMatch.index + constructorMatch[0].indexOf("(") + 1;
      constructorParams.push(...parseParameters(constructorMatch[1] ?? "", source, parameterOffset));
    }
    classes.push({ className, interfaces, constructorParams, filePath: path.resolve(filePath), line: line(source, classMatch.index), offset: classMatch.index });
    classRegex.lastIndex = bodyEnd;
  }
  return classes;
}

function projectAnomaly(filePath: string, source: string, offset: number, code: string, severity: "error" | "warning", message: string, remediationHint: string, unitIndex: number): XrayAnomaly {
  const location = lineAndColumn(source, offset);
  return {
    id: `${code}-${createHash("sha1").update(filePath + offset + message).digest("hex").slice(0, 10)}`,
    code, severity, unitIndex, targetIds: [path.relative(process.cwd(), filePath)], message,
    evidence: { filePath }, location, remediationHint
  };
}

function endpointDependencies(filePath: string, source: string): Array<{ type: string; route: string; line: number; offset: number }> {
  const dependencies: Array<{ type: string; route: string; line: number; offset: number }> = [];
  const endpoint = /\bMap(?:Get|Post|Put|Delete|Patch)\s*\(\s*"([^"]+)"\s*,\s*(?:async\s*)?\(([^)]*)\)\s*=>/g;
  const masked = maskCommentsAndLiterals(source);
  let match: RegExpExecArray | null;
  while ((match = endpoint.exec(source)) !== null) {
    if (!/\S/.test(masked.slice(match.index, match.index + 3))) continue;
    for (const parameter of parseParameters(match[2] ?? "", source, match.index)) {
      if (!BUILTIN_DI_TYPES.has(parameter.type)
        && ((/^I[A-Z]/.test(parameter.type)) || /(Service|Repository|DbContext|Manager|Handler|Client)$/.test(parameter.type))) {
        dependencies.push({ type: parameter.type, route: match[1] ?? "", line: parameter.line, offset: match.index });
      }
    }
  }
  return dependencies;
}

export async function scanCsharpProject(rootPath: string, options: CsharpScanOptions = {}): Promise<CsharpProjectResult> {
  const root = path.resolve(rootPath);
  const rootStat = await stat(root);
  if (!rootStat.isDirectory()) throw new Error(`C# project root is not a directory: ${root}`);
  const files = await discoverCsharpProjectFiles(root, options.maxFiles ?? 1000);
  const scannedFiles: string[] = [];
  const fileUnit = new Map<string, number>();
  const sources = new Map<string, string>();
  const units: ArtifactUnit[] = [];
  const registrations: CsharpDiRegistration[] = [];
  const classes: CsharpClassNode[] = [];
  const anomalies: XrayAnomaly[] = [];
  const roslyn = await analyzeWithRoslyn("analyze-project", root, {
    maxFiles: options.maxFiles ?? 1000,
    maxBytes: options.maxBytes ?? 4 * 1024 * 1024
  });
  const roslynFiles = new Map((roslyn?.files ?? []).map((file) => [resolvedPathKey(file.filePath), file]));

  for (const filePath of files) {
    const information = await stat(filePath);
    if (information.size > (options.maxBytes ?? 4 * 1024 * 1024)) continue;
    const unitIndex = units.length;
    const source = (await readFile(filePath)).toString("utf8");
    scannedFiles.push(filePath);
    fileUnit.set(filePath, unitIndex);
    sources.set(filePath, source);
    units.push({ index: unitIndex, name: path.relative(root, filePath), hidden: false, sourcePath: filePath, shapes: [] });
    const semanticFile = roslynFiles.get(resolvedPathKey(filePath));
    if (roslyn && !semanticFile && filePath.toLowerCase().endsWith(".cs") && process.env.CSHARP_XRAY_ROSLYN_REQUIRED === "1") {
      throw new Error(`Roslyn project file was not matched: requested=${filePath}; returned=${roslyn.files.map((file) => file.filePath).join(",")}`);
    }
    const fileAnomalies = mergeRoslynFindings(filePath, source, scanCsharpContent(filePath, source), semanticFile?.findings).map((item) => ({
      ...item,
      unitIndex,
      targetIds: [path.relative(root, filePath)]
    }));
    anomalies.push(...fileAnomalies);
    if (filePath.toLowerCase().endsWith(".cs")) {
      if (semanticFile) {
        registrations.push(...semanticFile.registrations.map((registration) => ({
          ...registration,
          filePath: path.resolve(filePath)
        })));
        classes.push(...semanticFile.classes.map((node) => ({
          className: node.name,
          interfaces: node.interfaces,
          constructorParams: node.constructorParameters,
          filePath: path.resolve(filePath),
          line: node.line,
          offset: node.offset
        })));
      } else {
        registrations.push(...extractDiRegistrations(filePath, source));
        classes.push(...extractCsharpClasses(filePath, source));
      }
    }
  }

  const byService = new Map(registrations.map((registration) => [registration.serviceType, registration]));
  const byImplementation = new Map(classes.map((node) => [node.className, node]));

  for (const registration of registrations) {
    if (registration.lifetime !== "Singleton") continue;
    const implementation = byImplementation.get(registration.implementationType);
    if (!implementation) continue;
    const visited = new Set<string>();
    function captive(type: string): CsharpDiRegistration | undefined {
      if (visited.has(type)) return undefined;
      visited.add(type);
      const dependency = byService.get(type);
      if (!dependency) return undefined;
      if (dependency.lifetime === "Scoped" || dependency.lifetime === "Transient") return dependency;
      const implementationNode = byImplementation.get(dependency.implementationType);
      return implementationNode?.constructorParams.map((item) => captive(item.type)).find(Boolean);
    }
    for (const parameter of implementation.constructorParams) {
      if (BUILTIN_DI_TYPES.has(parameter.type)) continue;
      const dependency = captive(parameter.type);
      if (!dependency) continue;
      const source = sources.get(implementation.filePath) ?? "";
      anomalies.push(projectAnomaly(implementation.filePath, source, parameter.offset, "CS-019", "error",
        `Singleton ${implementation.className} depends on ${parameter.type} through a ${dependency.lifetime.toLowerCase()} service registration.`,
        "Change the singleton lifetime or resolve the dependency through IServiceScopeFactory.", fileUnit.get(implementation.filePath) ?? 0));
    }
  }

  for (const implementation of classes) {
    const serviceRegistration = [...registrations].find((registration) => registration.implementationType === implementation.className);
    if (!serviceRegistration) continue;
    for (const parameter of implementation.constructorParams) {
      if (BUILTIN_DI_TYPES.has(parameter.type) || byService.has(parameter.type)) continue;
      const source = sources.get(implementation.filePath) ?? "";
      anomalies.push(projectAnomaly(implementation.filePath, source, parameter.offset, "CS-020", "error",
        `${implementation.className} requires ${parameter.type}, but no DI registration was found.`,
        `Register ${parameter.type} with the intended service lifetime.`, fileUnit.get(implementation.filePath) ?? 0));
    }
  }

  for (const filePath of scannedFiles) {
    if (!filePath.toLowerCase().endsWith(".cs")) continue;
    const source = sources.get(filePath) ?? "";
    for (const dependency of endpointDependencies(filePath, source)) {
      if (byService.has(dependency.type) || BUILTIN_DI_TYPES.has(dependency.type)) continue;
      anomalies.push(projectAnomaly(filePath, source, dependency.offset, "CS-020", "error",
        `Minimal API route ${dependency.route} requires ${dependency.type}, but no DI registration was found.`,
        `Register ${dependency.type} in builder.Services.`, fileUnit.get(filePath) ?? 0));
    }
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const reportedCycles = new Set<string>();
  function visitDependency(type: string, trail: string[]): void {
    if (visiting.has(type)) {
      const start = trail.indexOf(type);
      const cycle = [...trail.slice(start), type];
      const key = cycle.slice().sort().join("|");
      if (reportedCycles.has(key)) return;
      reportedCycles.add(key);
      const node = byImplementation.get(type);
      if (node) {
        const source = sources.get(node.filePath) ?? "";
        anomalies.push(projectAnomaly(node.filePath, source, node.offset, "CS-021", "error",
          `Circular DI dependency: ${cycle.join(" -> ")}.`,
          "Break the cycle by moving shared behavior or reversing one dependency.", fileUnit.get(node.filePath) ?? 0));
      }
      return;
    }
    if (visited.has(type)) return;
    visiting.add(type);
    const node = byImplementation.get(type);
    for (const parameter of node?.constructorParams ?? []) {
      const dependency = byService.get(parameter.type);
      if (dependency) visitDependency(dependency.implementationType, [...trail, type]);
    }
    visiting.delete(type);
    visited.add(type);
  }
  for (const registration of registrations) visitDependency(registration.implementationType, []);

  anomalies.sort((left, right) => left.unitIndex - right.unitIndex || (left.location?.line ?? 0) - (right.location?.line ?? 0) || left.code.localeCompare(right.code));
  const combinedSource = scannedFiles.map((file) => sources.get(file) ?? "").join("\n");
  return {
    rootPath: root,
    files: scannedFiles,
    registrations,
    classes,
    scan: {
      schemaVersion: "1.0.0",
      scanId: `csharp-project-${createHash("sha256").update(combinedSource).digest("hex").slice(0, 16)}`,
      domain: "csharp-project",
      provider: "csharp-xray",
      targetPath: root,
      targetHash: createHash("sha256").update(combinedSource).digest("hex"),
      scannedAt: new Date().toISOString(),
      summary: {
        targetCount: units.length,
        errorCount: anomalies.filter((item) => item.severity === "error").length,
        warningCount: anomalies.filter((item) => item.severity === "warning").length,
        infoCount: anomalies.filter((item) => item.severity === "info").length
      },
      units,
      anomalies
    }
  };
}
