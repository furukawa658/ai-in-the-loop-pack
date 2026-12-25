import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { ArtifactUnit, ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";
import type { CsharpRuleFinding, CsharpScanOptions, CsharpSourceEdit } from "./model.js";
import { analyzeWithRoslyn, resolvedPathKey, type RoslynFinding } from "./roslyn.js";

export const CSHARP_RULES = [
  "CS-001", "CS-002", "CS-003", "CS-004", "CS-005", "CS-006", "CS-007",
  "CS-008", "CS-009", "CS-010", "CS-011", "CS-012", "CS-013", "CS-014",
  "CS-015", "CS-016", "CS-017", "CS-018", "CS-019", "CS-020", "CS-021"
] as const;

export const SUPPORTED_CSHARP_EXTENSIONS = new Set([".cs", ".csproj", ".config"]);

function hash(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function isSupportedCsharpFile(filePath: string): boolean {
  const name = path.basename(filePath).toLowerCase();
  return name.endsWith(".cs") || name.endsWith(".csproj") || name === "web.config";
}

export function lineAndColumn(source: string, offset: number): { line: number; column: number } {
  const prefix = source.slice(0, Math.max(0, Math.min(offset, source.length)));
  const lines = prefix.split("\n");
  return { line: lines.length, column: (lines.at(-1)?.length ?? 0) + 1 };
}

function markMasked(chars: string[], start: number, end: number): void {
  for (let index = start; index < end; index += 1) {
    if (chars[index] !== "\n" && chars[index] !== "\r") chars[index] = " ";
  }
}

export function maskCommentsAndLiterals(source: string): string {
  const chars = source.split("");
  let index = 0;
  while (index < source.length) {
    if (source.startsWith("//", index)) {
      const start = index;
      while (index < source.length && source[index] !== "\n") index += 1;
      markMasked(chars, start, index);
      continue;
    }
    if (source.startsWith("/*", index)) {
      const start = index;
      index += 2;
      while (index < source.length && !source.startsWith("*/", index)) index += 1;
      index = Math.min(source.length, index + 2);
      markMasked(chars, start, index);
      continue;
    }
    const verbatimPrefix = source.startsWith('@"', index) || source.startsWith('$@"', index) || source.startsWith('@$"', index);
    const interpolatedPrefix = source.startsWith('$"', index);
    if (source[index] === '"' || verbatimPrefix || interpolatedPrefix) {
      const start = index;
      const prefixLength = verbatimPrefix ? (source.startsWith('$@"', index) || source.startsWith('@$"', index) ? 2 : 1) : (interpolatedPrefix ? 1 : 0);
      index += prefixLength + 1;
      while (index < source.length) {
        if (verbatimPrefix && source[index] === '"') {
          if (source[index + 1] === '"') { index += 2; continue; }
          index += 1;
          break;
        }
        if (!verbatimPrefix && source[index] === "\\") { index = Math.min(source.length, index + 2); continue; }
        if (source[index] === '"') { index += 1; break; }
        index += 1;
      }
      markMasked(chars, start, index);
      continue;
    }
    if (source[index] === "'") {
      const start = index;
      index += 1;
      while (index < source.length) {
        if (source[index] === "\\") { index = Math.min(source.length, index + 2); continue; }
        if (source[index] === "'") { index += 1; break; }
        index += 1;
      }
      markMasked(chars, start, index);
      continue;
    }
    index += 1;
  }
  return chars.join("");
}

function codeAt(masked: string, offset: number): boolean {
  return Boolean(masked[offset] && !/\s/.test(masked[offset]));
}

function findMatchingDelimiter(source: string, openOffset: number, open: string, close: string): number {
  const masked = maskCommentsAndLiterals(source);
  let depth = 1;
  let index = openOffset + 1;
  while (index < masked.length) {
    if (masked[index] === open) depth += 1;
    else if (masked[index] === close) {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
    index += 1;
  }
  return source.length;
}

export function findMatchingBrace(source: string, openBrace: number): number {
  return findMatchingDelimiter(source, openBrace, "{", "}");
}

export function methodContext(source: string, offset: number): { start: number; bodyStart: number; bodyEnd: number; name: string; returnType: string; parameters: string; prefix: string; isAsync: boolean } | undefined {
  const masked = maskCommentsAndLiterals(source);
  const regex = /\b((?:(?:public|private|internal|protected|static|virtual|override|sealed|partial)\s+)*)((?:async)\s+)?([A-Za-z0-9_<>,?.\[\]]+)\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)\s*\{/gm;
  let match: RegExpExecArray | null;
  let selected: RegExpExecArray | undefined;
  while ((match = regex.exec(masked)) !== null) {
    if (match.index > offset) break;
    selected = match;
  }
  if (!selected) return undefined;
  const bodyStart = selected.index + selected[0].lastIndexOf("{");
  const bodyEnd = findMatchingBrace(source, bodyStart);
  if (offset >= bodyEnd) return undefined;
  return {
    start: selected.index,
    bodyStart,
    bodyEnd,
    prefix: selected[1] ?? "",
    isAsync: Boolean(selected[2]),
    returnType: selected[3] ?? "",
    name: selected[4] ?? "",
    parameters: selected[5] ?? ""
  };
}

function patchFor(edit: CsharpSourceEdit, anomalyId: string) {
  return {
    id: `${anomalyId}-patch`,
    signature: `${edit.start}:${edit.end}:${edit.replacement}`,
    anomalyId,
    op: "replace-text",
    unitIndex: 0,
    targetId: "source",
    arguments: { start: edit.start, end: edit.end, replacement: edit.replacement },
    rationale: edit.description
  };
}

function issue(filePath: string, source: string, finding: CsharpRuleFinding): XrayAnomaly {
  const start = lineAndColumn(source, finding.offset);
  const end = lineAndColumn(source, finding.endOffset ?? Math.min(source.length, finding.offset + 1));
  const anomalyId = `${finding.code}-${finding.offset}-${createHash("sha1").update(path.basename(filePath) + source.slice(finding.offset, finding.endOffset)).digest("hex").slice(0, 8)}`;
  return {
    id: anomalyId,
    code: finding.code,
    severity: finding.severity,
    unitIndex: 0,
    targetIds: [path.basename(filePath)],
    message: finding.message,
    evidence: finding.evidence ?? {},
    location: { ...start, endLine: end.line, endColumn: end.column },
    remediationHint: finding.remediationHint,
    cwe: finding.cwe,
    suggestedPatches: finding.edit ? [patchFor(finding.edit, anomalyId)] : undefined
  };
}

function normalizeFindAsyncTrap(expression: string): string {
  return expression.replace(/\.FindAsync\s*\(\s*([^,\[\]()]+?)\s*,\s*((?:ct|cancellationToken|token))\s*\)/g,
    ".FindAsync(new object?[] { $1 }, $2)");
}

function pushRegex(source: string, masked: string, findings: CsharpRuleFinding[], expression: RegExp, create: (match: RegExpExecArray) => CsharpRuleFinding | undefined): void {
  expression.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = expression.exec(masked)) !== null) {
    const finding = create(match);
    if (finding) findings.push(finding);
    if (match[0].length === 0) expression.lastIndex += 1;
  }
}

export function scanCsharpCoreSource(filePath: string, source: string): XrayAnomaly[] {
  const masked = maskCommentsAndLiterals(source);
  const findings: CsharpRuleFinding[] = [];
  const baseName = path.basename(filePath).toLowerCase();

  if (baseName.endsWith(".csproj")) {
    const nullable = /<Nullable>\s*disable\s*<\/Nullable>/i.exec(source);
    if (nullable?.index !== undefined) findings.push({
      code: "CS-008", severity: "warning", offset: nullable.index, endOffset: nullable.index + nullable[0].length,
      message: "Nullable reference types are disabled in the project.",
      remediationHint: "Enable nullable reference types and resolve resulting warnings.",
      edit: { start: nullable.index, end: nullable.index + nullable[0].length, replacement: "<Nullable>enable</Nullable>", description: "Enable nullable reference types" }
    });
    return findings.map((finding) => issue(filePath, source, finding));
  }

  if (baseName === "web.config") {
    const aspNetCore = /<aspNetCore\b[^>]*>/i.exec(source);
    if (aspNetCore?.index !== undefined && !/hostingModel\s*=\s*["']inprocess["']/i.test(aspNetCore[0])) findings.push({
      code: "CS-018", severity: "warning", offset: aspNetCore.index, endOffset: aspNetCore.index + aspNetCore[0].length,
      message: "The IIS ASP.NET Core handler does not explicitly use in-process hosting.",
      remediationHint: "Declare hostingModel=\"inprocess\" when the deployed application expects IIS in-process hosting."
    });
    return findings.map((finding) => issue(filePath, source, finding));
  }

  if (!baseName.endsWith(".cs")) return [];

  pushRegex(source, masked, findings,
    /([A-Za-z_][A-Za-z0-9_.]*(?:\s*<[^>]+>)?\s*\((?:[^(){};\r\n]|\([^(){};\r\n]*\))*\))\s*(\.\s*GetAwaiter\s*\(\s*\)\s*\.\s*GetResult\s*\(\s*\)|\.\s*Result\b|\.\s*Wait\s*\(\s*\))/g,
    (match) => {
      const expression = `${match[1]}${match[2]}`.replace(/\s+/g, " ");
      const isTaskLike = /\b[A-Za-z0-9_]+Async\s*(?:<[^>]+>)?\s*\(/.test(match[1] ?? "") || match[2]?.includes("GetAwaiter") || /\b(?:Task|ValueTask)\b/.test(match[1] ?? "");
      if (!isTaskLike) return undefined;
      const replacement = `await ${normalizeFindAsyncTrap(match[1] ?? "")}`;
      const context = methodContext(source, match.index);
      const breaksPublicApi = context ? /\bpublic\b/.test(context.prefix) && !context.isAsync : false;
      return {
        code: "CS-001", severity: "error", offset: match.index, endOffset: match.index + match[0].length,
        message: `Sync-over-Async blocks ${expression.trim()}.`,
        remediationHint: "Await the asynchronous operation and promote the enclosing method or lambda to async.",
        edit: breaksPublicApi ? undefined : { start: match.index, end: match.index + match[0].length, replacement, description: "Replace synchronous wait with await" }
      };
    });

  pushRegex(source, masked, findings,
    /\.(AsEnumerable|ToList|ToArray)\s*\(\s*\)\s*\.\s*(Where|OrderBy|OrderByDescending|FirstOrDefault|SingleOrDefault|Count)\s*\(/g,
    (match) => ({
      code: "CS-002", severity: "warning", offset: match.index, endOffset: match.index + match[0].length,
      message: `.${match[1]}() materializes data before .${match[2]}().`,
      remediationHint: `Move .${match[2]}(...) before materialization so EF Core performs the operation in the database.`
    }));

  pushRegex(source, masked, findings,
    /\bAddSingleton\s*<[^>]+>\s*\(\s*[A-Za-z0-9_]+\s*=>[\s\S]{0,240}?\bGetRequiredService\s*<\s*([A-Za-z0-9_]+DbContext)\s*>/g,
    (match) => ({
      code: "CS-003", severity: "error", offset: match.index, endOffset: match.index + match[0].length,
      message: `A singleton factory resolves scoped ${match[1]} directly.`,
      remediationHint: "Use AddScoped or resolve the DbContext through IServiceScopeFactory.",
      evidence: { capturedType: match[1] ?? null }
    }));

  pushRegex(source, masked, findings, /\bnew\s+HttpClient\s*\(\s*\)/g, (match) => ({
    code: "CS-004", severity: "warning", offset: match.index, endOffset: match.index + match[0].length,
    message: "HttpClient is created directly with new HttpClient().",
    remediationHint: "Inject IHttpClientFactory and create or reuse a configured client."
  }));

  const rawSql = /\b(FromSqlRaw|ExecuteSqlRaw|ExecuteSqlRawAsync)\s*\(\s*\$"/g;
  let rawMatch: RegExpExecArray | null;
  while ((rawMatch = rawSql.exec(source)) !== null) {
    if (!codeAt(masked, rawMatch.index)) continue;
    const fixed = (rawMatch[1] ?? "").replace("Raw", "Interpolated");
    findings.push({
      code: "CS-005", severity: "error", offset: rawMatch.index, endOffset: rawMatch.index + rawMatch[0].length,
      message: `${rawMatch[1]} receives an interpolated SQL string.`,
      remediationHint: `Use ${fixed} with parameters.`, cwe: "CWE-89",
      edit: { start: rawMatch.index, end: rawMatch.index + (rawMatch[1]?.length ?? 0), replacement: fixed, description: "Use EF Core interpolated raw SQL" }
    });
  }

  pushRegex(source, masked, findings,
    /(^|[;{}])([ \t\r\n]*)(var|[A-Za-z0-9_<>?.,\[\]]+)\s+([A-Za-z0-9_]+)\s*=\s*new\s+(SqlConnection|NpgsqlConnection|SqliteConnection|FileStream|MemoryStream|StreamWriter|StreamReader)\s*\(/gm,
    (match) => {
      const declarationStart = match.index + (match[1]?.length ?? 0) + (match[2]?.length ?? 0);
      const variable = match[4] ?? "";
      const context = methodContext(source, declarationStart);
      const body = context ? source.slice(context.bodyStart, context.bodyEnd) : source.slice(declarationStart);
      const escapedName = variable.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const ownershipEscapes = new RegExp(`\\breturn\\s+(?:[^;]*\\b)?${escapedName}\\b|\\b${escapedName}\\.Dispose(?:Async)?\\s*\\(|\\busing\\s*\\(|=>\\s*${escapedName}\\b`).test(body);
      return {
        code: "CS-006", severity: "warning", offset: declarationStart, endOffset: match.index + match[0].length,
        message: `${match[5]} is created without a using declaration.`,
        remediationHint: "Dispose the resource with a using declaration.",
        edit: ownershipEscapes ? undefined : { start: declarationStart, end: declarationStart, replacement: "using ", description: "Add using declaration" }
      };
    });

  pushRegex(source, masked, findings,
    /\b(ToListAsync|FirstOrDefaultAsync|SingleOrDefaultAsync|AnyAsync|CountAsync|SaveChangesAsync)\s*\(\s*\)/g,
    (match) => {
      const context = methodContext(source, match.index);
      if (!context) return undefined;
      const header = source.slice(context.start, context.bodyStart);
      const cancellation = /\bCancellationToken\s+([A-Za-z0-9_]+)/.exec(header);
      if (!cancellation?.[1]) return undefined;
      return {
        code: "CS-007", severity: "warning", offset: match.index, endOffset: match.index + match[0].length,
        message: `The active CancellationToken is not passed to ${match[1]}().`,
        remediationHint: `Pass ${cancellation[1]} to the asynchronous operation.`,
        edit: { start: match.index, end: match.index + match[0].length, replacement: `${match[1]}(${cancellation[1]})`, description: "Propagate CancellationToken" }
      };
    });

  pushRegex(source, masked, findings, /^[ \t]*#pragma\s+warning\s+disable\s+(CS86\d{2}|CS0168|CS1998)\b/gm, (match) => ({
    code: "CS-008", severity: "warning", offset: match.index, endOffset: match.index + match[0].length,
    message: `Compiler warning ${match[1]} is suppressed.`,
    remediationHint: "Remove the suppression and fix the nullable, unused, or async warning at its source."
  }));

  pushRegex(source, masked, findings, /\bpublic\s+decimal\??\s+([A-Za-z0-9_]+)\s*\{\s*get;/g, (match) => {
    const propertyName = match[1] ?? "";
    const lookbehind = masked.slice(Math.max(0, match.index - 160), match.index);
    const hasColumnPrecision = /\[Column\s*\(\s*TypeName\s*=\s*"decimal/.test(lookbehind);
    const fluentPrecision = new RegExp(`Property\\s*\\([^)]*\\.${propertyName}\\s*\\)\\s*\\.HasPrecision`).test(masked);
    if (hasColumnPrecision || fluentPrecision) return undefined;
    return {
      code: "CS-009", severity: "warning", offset: match.index, endOffset: match.index + match[0].length,
      message: `Decimal property ${propertyName} has no explicit precision.`,
      remediationHint: "Configure precision with [Column(TypeName=\"decimal(18, 2)\")] or HasPrecision(18, 2).",
      evidence: { propertyName }
    };
  });

  const mapGet = /\bMapGet\s*\([\s\S]{0,1400}?\)\s*(?:\.RequireAuthorization\s*\([^)]*\))?\s*;/g;
  let endpointMatch: RegExpExecArray | null;
  while ((endpointMatch = mapGet.exec(source)) !== null) {
    if (!codeAt(masked, endpointMatch.index)) continue;
    const statement = endpointMatch[0];
    if (/\bAsNoTracking\s*\(/.test(statement) || /\bSaveChanges/.test(statement)) continue;
    const query = /(\b[A-Za-z0-9_]+\.[A-Z][A-Za-z0-9_]+)(?=\s*\.\s*(?:Where|Include|OrderBy|OrderByDescending|Select|ToListAsync|FirstOrDefaultAsync)\b)/.exec(statement);
    if (!query?.[1]) continue;
    const absoluteOffset = endpointMatch.index + (query.index ?? 0) + query[1].length;
    findings.push({
      code: "CS-010", severity: "warning", offset: absoluteOffset, endOffset: absoluteOffset + 1,
      message: `Read endpoint query ${query[1]} is tracked.`,
      remediationHint: "Insert AsNoTracking() before filtering, ordering, or materializing the read query.",
      edit: { start: absoluteOffset, end: absoluteOffset, replacement: ".AsNoTracking()", description: "Use a non-tracking EF Core query" }
    });
  }

  const methodRegex = /\b(?:public|private|internal|protected)(?:\s+(?:static|virtual|override|sealed|async))*\s+[A-Za-z0-9_<>,?.\[\]]+\s+([A-Za-z0-9_]+)\s*\([^)]*\)\s*\{/g;
  let methodMatch: RegExpExecArray | null;
  while ((methodMatch = methodRegex.exec(masked)) !== null) {
    const openBrace = methodMatch.index + methodMatch[0].lastIndexOf("{");
    const bodyEnd = findMatchingBrace(source, openBrace);
    const body = masked.slice(openBrace, bodyEnd);
    const saves = [...body.matchAll(/\bSaveChangesAsync\s*\(/g)];
    if (saves.length >= 2 && !/\bBeginTransactionAsync\b/.test(body)) findings.push({
      code: "CS-011", severity: "warning", offset: methodMatch.index, endOffset: methodMatch.index + methodMatch[0].length,
      message: `${methodMatch[1]} calls SaveChangesAsync() ${saves.length} times without an explicit transaction.`,
      remediationHint: "Wrap the complete update in BeginTransactionAsync() and commit only after all writes succeed."
    });
    methodRegex.lastIndex = Math.max(methodRegex.lastIndex, bodyEnd);
  }

  pushRegex(source, masked, findings,
    /\.FindAsync\s*\(\s*([^,\[\]()]+?)\s*,\s*((?:ct|cancellationToken|token))\s*\)/g,
    (match) => ({
      code: "CS-012", severity: "error", offset: match.index, endOffset: match.index + match[0].length,
      message: `FindAsync(${match[1]}, ${match[2]}) can bind ${match[2]} as a second key value.`,
      remediationHint: "Pass an object array for key values and the CancellationToken as the second overload argument.",
      edit: { start: match.index, end: match.index + match[0].length, replacement: `.FindAsync(new object?[] { ${match[1]?.trim()} }, ${match[2]})`, description: "Fix the EF Core FindAsync overload" }
    }));

  pushRegex(source, source, findings,
    /\bMapGet\s*\(\s*"[^"]+"\s*,\s*(?:async\s*)?\(([^)]*)\)\s*=>/g,
    (match) => {
      if (!codeAt(masked, match.index)) return undefined;
      const parameters = match[1] ?? "";
      if (!/\b(?:[A-Za-z0-9_]+Request|[A-Za-z0-9_]+Command|[A-Za-z0-9_]+Payload|[A-Za-z0-9_]+Dto)\b/.test(parameters)
        || /\[(?:AsParameters|FromQuery)\]/.test(parameters)) return undefined;
      return {
        code: "CS-013", severity: "error", offset: match.index, endOffset: match.index + match[0].length,
        message: "A complex request type is used directly in a MapGet handler.",
        remediationHint: "Use [AsParameters] or [FromQuery] for GET request binding."
      };
    });

  const mutatingEndpoint = /\b(app|group)\.(MapPost|MapPut|MapDelete|MapPatch)\s*\(\s*"([^"]+)"/g;
  while ((endpointMatch = mutatingEndpoint.exec(source)) !== null) {
    if (!codeAt(masked, endpointMatch.index)) continue;
    const openParenthesis = endpointMatch.index + endpointMatch[0].lastIndexOf("(");
    const closeEnd = findMatchingDelimiter(source, openParenthesis, "(", ")");
    if (closeEnd >= source.length) continue;
    const semicolonRelative = source.slice(closeEnd).indexOf(";");
    if (semicolonRelative < 0 || semicolonRelative > 300) continue;
    const semicolonOffset = closeEnd + semicolonRelative;
    const statement = source.slice(endpointMatch.index, semicolonOffset + 1);
    const route = endpointMatch[3] ?? "";
    const target = endpointMatch[1];
    const groupHasAuth = target === "group" && /\.RequireAuthorization\s*\(/.test(source.slice(0, endpointMatch.index));
    const intentionallyPublic = /\/(?:login|signin|auth|health|webhook)(?:\/|$)/i.test(route);
    const explicitPolicy = /\.(?:RequireAuthorization|AllowAnonymous)\s*\(/.test(statement);
    if (groupHasAuth || intentionallyPublic || explicitPolicy) continue;
    findings.push({
      code: "CS-014", severity: "error", offset: endpointMatch.index, endOffset: semicolonOffset + 1,
      message: `${endpointMatch[2]} ${route} has no authorization declaration.`,
      remediationHint: "Require authorization or explicitly declare AllowAnonymous().", cwe: "CWE-862",
      evidence: { route }
    });
  }

  pushRegex(source, masked, findings,
    /Results\.(BadRequest|Problem|Json|Ok)\s*\(\s*[A-Za-z0-9_]+\.(?:ToString\s*\(\s*\)|StackTrace)\s*\)/g,
    (match) => ({
      code: "CS-015", severity: "error", offset: match.index, endOffset: match.index + match[0].length,
      message: "Exception details are returned to the HTTP client.",
      remediationHint: "Return a generic RFC 7807 problem response and log detailed exception data server-side.", cwe: "CWE-209",
      edit: { start: match.index, end: match.index + match[0].length, replacement: "Results.Problem(statusCode: 500)", description: "Return a generic problem response" }
    }));

  const relativeWrite = /\bFile\.(WriteAllText|WriteAllTextAsync|WriteAllBytes|WriteAllBytesAsync|AppendAllText|AppendAllTextAsync|Create|OpenWrite)\s*\(\s*"(?![A-Za-z]:\\|\\\\|\/)([^"]+)"/g;
  let writeMatch: RegExpExecArray | null;
  while ((writeMatch = relativeWrite.exec(source)) !== null) {
    if (!codeAt(masked, writeMatch.index)) continue;
    const relativePath = writeMatch[2] ?? "";
    findings.push({
      code: "CS-016", severity: "error", offset: writeMatch.index, endOffset: writeMatch.index + writeMatch[0].length,
      message: `File.${writeMatch[1]} writes to relative path ${relativePath}.`,
      remediationHint: "Resolve the output path against ContentRootPath or an application-owned writable directory.", cwe: "CWE-73"
    });
  }

  pushRegex(source, masked, findings,
    /\b(?:private|internal|public)\s+static\s+(?!readonly\b)(Dictionary|List|HashSet|ConcurrentDictionary|DataTable)(?:<[^>]+>)?\s+([A-Za-z0-9_]+)\s*=/g,
    (match) => {
      if (/(Logger|JsonSerializerOptions|Regex|Encoding|TimeSpan)/.test(match[1] ?? "")) return undefined;
      return {
        code: "CS-017", severity: "warning", offset: match.index, endOffset: match.index + match[0].length,
        message: `Mutable static state ${match[2]} is process-local.`,
        remediationHint: "Move shared state to IMemoryCache, IDistributedCache, or durable storage."
      };
    });

  pushRegex(source, masked, findings, /\.UseKestrel\s*\(/g, (match) => ({
    code: "CS-018", severity: "warning", offset: match.index, endOffset: match.index + match[0].length,
    message: "Program.cs overrides the default Kestrel host configuration.",
    remediationHint: "For IIS in-process hosting, prefer the default host and configure supported limits in appsettings or web.config."
  }));

  findings.sort((left, right) => left.offset - right.offset);
  return findings.map((finding) => issue(filePath, source, finding));
}

export function scanCsharpContent(filePath: string, source: string): XrayAnomaly[] {
  return scanCsharpCoreSource(filePath, source);
}

function units(filePath: string): ArtifactUnit[] {
  return [{ index: 0, name: path.basename(filePath), hidden: false, sourcePath: path.resolve(filePath), shapes: [] }];
}

export function makeCsharpScanResult(filePath: string, source: string, anomalies: XrayAnomaly[], extraUnits: ArtifactUnit[] = [], originalBytes?: Buffer): ScanResult {
  const bytes = originalBytes ?? Buffer.from(source, "utf8");
  const absolute = path.resolve(filePath);
  const targetHash = hash(bytes);
  const allUnits = extraUnits.length > 0 ? extraUnits : units(absolute);
  return {
    schemaVersion: "1.0.0",
    scanId: `csharp-xray-${targetHash.slice(0, 16)}`,
    domain: "csharp-source",
    provider: "csharp-xray",
    targetPath: absolute,
    targetHash,
    scannedAt: new Date().toISOString(),
    summary: {
      targetCount: allUnits.length,
      errorCount: anomalies.filter((item) => item.severity === "error").length,
      warningCount: anomalies.filter((item) => item.severity === "warning").length,
      infoCount: anomalies.filter((item) => item.severity === "info").length
    },
    units: allUnits,
    anomalies
  };
}

function semanticAnomaly(filePath: string, source: string, finding: RoslynFinding): XrayAnomaly {
  const base = lineAndColumn(source, finding.start);
  const end = lineAndColumn(source, finding.end);
  const anomalyId = `${finding.code}-roslyn-${finding.start}-${createHash("sha1").update(filePath + finding.code + finding.message).digest("hex").slice(0, 8)}`;
  return {
    id: anomalyId,
    code: finding.code,
    severity: finding.severity,
    unitIndex: 0,
    targetIds: [path.basename(filePath)],
    message: finding.message,
    evidence: finding.evidence ? Object.fromEntries(Object.entries(finding.evidence)) : { analyzer: "roslyn" },
    location: { ...base, endLine: end.line, endColumn: end.column },
    remediationHint: finding.remediationHint,
    suggestedPatches: finding.suggestedPatch
      ? [{
          id: `${anomalyId}-patch`,
          signature: `${finding.suggestedPatch.start}:${finding.suggestedPatch.end}:${finding.suggestedPatch.replacement}`,
          anomalyId,
          op: "replace-text",
          unitIndex: 0,
          targetId: "source",
          arguments: {
            start: finding.suggestedPatch.start,
            end: finding.suggestedPatch.end,
            replacement: finding.suggestedPatch.replacement
          },
          rationale: finding.suggestedPatch.description
        }]
      : undefined
  };
}

export function mergeRoslynFindings(filePath: string, source: string, base: XrayAnomaly[], semantic?: RoslynFinding[]): XrayAnomaly[] {
  const semanticFindings = (semantic ?? []).map((finding) => semanticAnomaly(filePath, source, finding));
  const roslynAvailable = semantic !== undefined;
  const semanticCodes = new Set(semanticFindings.map((finding) => finding.code));
  const merged = base.filter((finding) => !(
    (finding.code === "CS-006" || finding.code === "CS-011") && roslynAvailable
    || finding.code === "CS-001" && semanticCodes.has("CS-001")
  ));
  const seen = new Set(merged.map((finding) => `${finding.code}:${finding.location?.line}:${finding.location?.column}`));
  for (const finding of semanticFindings) {
    const key = `${finding.code}:${finding.location?.line}:${finding.location?.column}`;
    if (!seen.has(key)) {
      merged.push(finding);
      seen.add(key);
    }
  }
  return merged.sort((left, right) => (left.location?.line ?? 0) - (right.location?.line ?? 0) || left.code.localeCompare(right.code));
}

export async function scanCsharp(filePath: string, options: CsharpScanOptions = {}): Promise<ScanResult> {
  const absolute = path.resolve(filePath);
  if (!isSupportedCsharpFile(absolute)) throw new Error(`Unsupported C# input: ${path.extname(absolute) || "(none)"}`);
  const information = await stat(absolute);
  const maxBytes = options.maxBytes ?? 4 * 1024 * 1024;
  if (information.size > maxBytes) throw new Error(`C# file exceeds maxBytes (${information.size} > ${maxBytes}).`);
  const bytes = await readFile(absolute);
  const source = bytes.toString("utf8");
  const base = scanCsharpContent(absolute, source);
  const roslyn = absolute.toLowerCase().endsWith(".cs") ? await analyzeWithRoslyn("analyze-file", absolute) : undefined;
  const semanticFile = roslyn?.files.find((file) => resolvedPathKey(file.filePath) === resolvedPathKey(absolute));
  if (roslyn && !semanticFile && process.env.CSHARP_XRAY_ROSLYN_REQUIRED === "1") {
    throw new Error(`Roslyn file was not matched: requested=${absolute}; returned=${roslyn.files.map((file) => file.filePath).join(",")}`);
  }
  const anomalies = mergeRoslynFindings(absolute, source, base, semanticFile?.findings);
  return makeCsharpScanResult(absolute, source, anomalies, [], bytes);
}
