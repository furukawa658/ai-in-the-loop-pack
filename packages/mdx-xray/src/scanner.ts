import { createHash } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { compile } from "@mdx-js/mdx";
import { parseDocument } from "yaml";
import type {
  ArtifactUnit,
  ScanResult,
  XrayAnomaly,
  XrayPatch
} from "@ai-in-the-loop/xray-core";

export interface MdxScanOptions {
  maxBytes?: number;
  requiredFrontmatterKeys?: string[];
  globalComponents?: string[];
}

export interface MdxRepairResult {
  before: ScanResult;
  after: ScanResult;
  modified: boolean;
  actions: string[];
}

interface FrontmatterBlock {
  exists: boolean;
  startLine: number;
  endLine: number;
  rawYaml: string;
  data: Record<string, unknown> | null;
  parseError?: string;
}

interface SourceLayout {
  lines: string[];
  fencedLines: Set<number>;
  ignoredRules: Map<number, Set<string>>;
  fileIgnoredRules: Set<string>;
  frontmatter: FrontmatterBlock;
}

interface Heading {
  depth: number;
  text: string;
  slug: string;
  line: number;
}

interface ImportEntry {
  source: string;
  specifiers: string[];
  line: number;
}

const ruleIds = new Set([
  "MDX-001",
  "MDX-002",
  "MDX-003",
  "MDX-004",
  "MDX-005",
  "MDX-006",
  "MDX-007"
]);

function hash(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
}

function sourceLayout(source: string): SourceLayout {
  const lines = source.split(/\r?\n/);
  const fencedLines = new Set<number>();
  const ignoredRules = new Map<number, Set<string>>();
  const fileIgnoredRules = new Set<string>();
  let fence: { marker: string; length: number } | undefined;

  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const line = lines[index] ?? "";
    const ignore = line.match(/\{\/\*\s*mdx-ray-ignore\s+([A-Z0-9,\s-]+)\*\/\}/);
    if (ignore) {
      const ids = (ignore[1] ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter((value) => ruleIds.has(value));
      if (lineNumber === 1) {
        for (const id of ids) fileIgnoredRules.add(id);
      } else {
        for (const targetLine of [lineNumber, lineNumber + 1]) {
          const rules = ignoredRules.get(targetLine) ?? new Set<string>();
          for (const id of ids) rules.add(id);
          ignoredRules.set(targetLine, rules);
        }
      }
    }

    const match = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (!fence && match) {
      fence = { marker: match[1]?.[0] ?? "`", length: match[1]?.length ?? 3 };
      fencedLines.add(lineNumber);
      continue;
    }
    if (fence) {
      fencedLines.add(lineNumber);
      if (match && match[1]?.[0] === fence.marker && match[1].length >= fence.length && !(match[2] ?? "").trim()) {
        fence = undefined;
      }
    }
  }

  const frontmatter = extractFrontmatter(lines);
  return { lines, fencedLines, ignoredRules, fileIgnoredRules, frontmatter };
}

function extractFrontmatter(lines: string[]): FrontmatterBlock {
  const firstDelimiter = lines.findIndex((line) => line.trim() === "---");
  if (firstDelimiter < 0) {
    return { exists: false, startLine: 0, endLine: 0, rawYaml: "", data: null };
  }

  const secondDelimiter = lines.findIndex((line, index) => index > firstDelimiter && line.trim() === "---");
  if (secondDelimiter < 0) {
    return {
      exists: true,
      startLine: firstDelimiter + 1,
      endLine: lines.length,
      rawYaml: lines.slice(firstDelimiter + 1).join("\n"),
      data: null,
      parseError: 'YAML frontmatter is missing the closing "---" delimiter.'
    };
  }

  const rawYamlLines = lines.slice(firstDelimiter + 1, secondDelimiter);
  if (firstDelimiter > 0 && !rawYamlLines.some((line) => /^\s*[^#\s][^:]*:\s*/.test(line))) {
    return { exists: false, startLine: 0, endLine: 0, rawYaml: "", data: null };
  }
  const rawYaml = rawYamlLines.join("\n");
  const document = parseDocument(rawYaml, { prettyErrors: true });
  if (document.errors.length > 0) {
    return {
      exists: true,
      startLine: firstDelimiter + 1,
      endLine: secondDelimiter + 1,
      rawYaml,
      data: null,
      parseError: document.errors[0]?.message ?? "Invalid YAML frontmatter."
    };
  }

  const value = document.toJS();
  return {
    exists: true,
    startLine: firstDelimiter + 1,
    endLine: secondDelimiter + 1,
    rawYaml,
    data: value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}
  };
}

function ignored(layout: SourceLayout, ruleId: string, line: number): boolean {
  return layout.fileIgnoredRules.has(ruleId) || Boolean(layout.ignoredRules.get(line)?.has(ruleId));
}

function finding(
  layout: SourceLayout,
  code: string,
  severity: XrayAnomaly["severity"],
  line: number,
  column: number,
  message: string,
  evidence: XrayAnomaly["evidence"] = {},
  remediation?: XrayAnomaly["remediation"],
  suggestedPatches?: XrayPatch[]
): XrayAnomaly | undefined {
  if (ignored(layout, code, line)) return undefined;
  return {
    id: `${code}-${line}-${column}-${message}`,
    code,
    severity,
    unitIndex: 0,
    targetIds: [],
    message,
    evidence,
    location: { line, column },
    remediation,
    remediationHint: remediation?.exampleSnippet ?? remediation?.strategy,
    suggestedPatches
  };
}

function pushFinding(target: XrayAnomaly[], value: XrayAnomaly | undefined): void {
  if (value) target.push(value);
}

function parseImports(layout: SourceLayout): ImportEntry[] {
  const entries: ImportEntry[] = [];
  for (let index = 0; index < layout.lines.length; index += 1) {
    const lineNumber = index + 1;
    if (layout.fencedLines.has(lineNumber)) continue;
    const match = (layout.lines[index] ?? "").match(/^\s*import\s+(.+?)\s+from\s+["']([^"']+)["']/);
    if (!match) continue;
    const specifiers: string[] = [];
    const clause = match[1] ?? "";
    const namespace = clause.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/);
    if (namespace?.[1]) specifiers.push(namespace[1]);
    const namedClause = clause.match(/\{([^}]*)\}/)?.[1];
    if (namedClause) {
      for (const part of namedClause.split(",")) {
        const local = part.trim().split(/\s+as\s+/).at(-1);
        if (local) specifiers.push(local);
      }
    } else {
      const defaultName = clause.split(",")[0]?.trim();
      if (defaultName && /^[A-Za-z_$][\w$]*$/.test(defaultName)) specifiers.push(defaultName);
    }
    entries.push({ source: match[2] ?? "", specifiers: [...new Set(specifiers)], line: lineNumber });
  }
  return entries;
}

function parseHeadings(layout: SourceLayout): Heading[] {
  const headings: Heading[] = [];
  for (let index = 0; index < layout.lines.length; index += 1) {
    const lineNumber = index + 1;
    if (layout.fencedLines.has(lineNumber)) continue;
    const match = (layout.lines[index] ?? "").match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (match) {
      const text = (match[2] ?? "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
      headings.push({ depth: match[1]?.length ?? 1, text, slug: slugify(text), line: lineNumber });
    }
  }
  return headings;
}

function compileBody(source: string, frontmatter: FrontmatterBlock): { value: string; lineOffset: number } {
  if (frontmatter.exists && frontmatter.startLine === 1 && !frontmatter.parseError) {
    const lines = source.split(/\r?\n/);
    return { value: lines.slice(frontmatter.endLine).join("\n"), lineOffset: frontmatter.endLine };
  }
  return { value: source, lineOffset: 0 };
}

function extractRelativeCandidates(filePath: string, source: string): string[] {
  const base = path.resolve(path.dirname(filePath), source);
  return [
    base,
    `${base}.mdx`,
    `${base}.md`,
    `${base}.tsx`,
    `${base}.ts`,
    `${base}.jsx`,
    `${base}.js`,
    path.join(base, "index.mdx"),
    path.join(base, "index.md"),
    path.join(base, "index.tsx"),
    path.join(base, "index.ts"),
    path.join(base, "index.jsx"),
    path.join(base, "index.js")
  ];
}

function componentNames(lines: string[], fencedLines: Set<number>): Map<string, number> {
  const names = new Map<string, number>();
  const expression = /<([A-Z][A-Za-z0-9_.]*)(?:\s[^<>]*?)?\/?>(?=.|$)/g;
  for (let index = 0; index < lines.length; index += 1) {
    if (fencedLines.has(index + 1)) continue;
    for (const match of (lines[index] ?? "").matchAll(expression)) {
      const root = (match[1] ?? "").split(".")[0] ?? "";
      if (root) names.set(root, (names.get(root) ?? 0) + 1);
    }
  }
  return names;
}

function units(filePath: string): ArtifactUnit[] {
  return [{
    index: 0,
    name: path.basename(filePath),
    hidden: false,
    sourcePath: filePath,
    shapes: []
  }];
}

export async function scanMdx(filePath: string, options: MdxScanOptions = {}): Promise<ScanResult> {
  const absolute = path.resolve(filePath);
  if (path.extname(absolute).toLowerCase() !== ".mdx") {
    throw new Error(`Unsupported MDX format: ${path.extname(absolute) || "(none)"}`);
  }

  const info = await stat(absolute);
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  if (info.size > maxBytes) throw new Error(`MDX file exceeds maxBytes (${info.size} > ${maxBytes}).`);

  const bytes = await readFile(absolute);
  const source = bytes.toString("utf8");
  const targetHash = hash(bytes);
  const layout = sourceLayout(source);
  const anomalies: XrayAnomaly[] = [];
  const frontmatter = layout.frontmatter;

  if (frontmatter.exists && frontmatter.startLine !== 1) {
    pushFinding(anomalies, finding(
      layout,
      "MDX-004",
      "error",
      frontmatter.startLine,
      1,
      `Frontmatter starts at line ${frontmatter.startLine}; it must start at line 1.`,
      { expectedLine: 1, actualLine: frontmatter.startLine },
      { strategy: "move-frontmatter", targetField: "frontmatter", exampleSnippet: "---\ntitle: Example\n---" }
    ));
  }
  if (frontmatter.parseError) {
    pushFinding(anomalies, finding(
      layout,
      "MDX-004",
      "error",
      frontmatter.startLine || 1,
      1,
      `Invalid YAML frontmatter: ${frontmatter.parseError}`,
      { parser: "yaml" },
      { strategy: "repair-yaml", targetField: "frontmatter" }
    ));
  }
  for (const key of options.requiredFrontmatterKeys ?? ["title"]) {
    if (!frontmatter.exists || !(key in (frontmatter.data ?? {}))) {
      pushFinding(anomalies, finding(
        layout,
        "MDX-004",
        "error",
        1,
        1,
        `Required frontmatter key "${key}" is missing.`,
        { key },
        { strategy: "add-frontmatter-key", targetField: key, exampleSnippet: `${key}: value` }
      ));
    }
  }

  let openFence: { line: number; marker: string; length: number } | undefined;
  for (let index = 0; index < layout.lines.length; index += 1) {
    const line = layout.lines[index] ?? "";
    const match = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (!match) continue;
    if (!openFence) {
      openFence = { line: index + 1, marker: match[1]?.[0] ?? "`", length: match[1]?.length ?? 3 };
    } else if (match[1]?.[0] === openFence.marker && match[1].length >= openFence.length && !(match[2] ?? "").trim()) {
      openFence = undefined;
    }
  }
  if (openFence) {
    pushFinding(anomalies, finding(
      layout,
      "MDX-007",
      "error",
      openFence.line,
      1,
      `Fenced code block opened at line ${openFence.line} is not closed.`,
      { marker: openFence.marker.repeat(openFence.length) },
      { strategy: "close-code-fence", targetField: "source", exampleSnippet: openFence.marker.repeat(openFence.length) }
    ));
  }

  for (let index = 0; index < layout.lines.length; index += 1) {
    const lineNumber = index + 1;
    if (layout.fencedLines.has(lineNumber)) continue;
    const line = layout.lines[index] ?? "";
    const opening = line.trim();
    if (/^<[A-Z][A-Za-z0-9_.]*(?:\s[^>]*)?>$/.test(opening) && !opening.endsWith("/>")) {
      const next = layout.lines[index + 1];
      if (next !== undefined && next.trim() && /^(#{1,6}\s|[-*+]\s|\d+\.\s|>\s|\*\*)/.test(next.trim())) {
        const patch: XrayPatch = {
          id: `MDX-002-${lineNumber}`,
          signature: `${targetHash}:MDX-002:${lineNumber}`,
          anomalyId: `MDX-002-${lineNumber}-1-missing-blank-line`,
          op: "insert-blank-line-after-opening-jsx",
          unitIndex: 0,
          targetId: String(lineNumber),
          arguments: { line: lineNumber },
          rationale: "Insert a blank line so inner Markdown is parsed as Markdown."
        };
        pushFinding(anomalies, finding(
          layout,
          "MDX-002",
          "warning",
          lineNumber,
          1,
          `Missing blank line after JSX opening tag "${opening}" before line ${lineNumber + 1}.`,
          { openingTag: opening, followingLine: next.trim() },
          { strategy: "insert-blank-line", targetField: "source", exampleSnippet: `${opening}\n\n${next.trim()}` },
          [patch]
        ));
      }
    }

    if (frontmatter.exists && lineNumber >= frontmatter.startLine && lineNumber <= frontmatter.endLine) continue;
    const withoutCode = line.replace(/`[^`]*`/g, "");
    const lessThan = withoutCode.match(/(^|\s)<(?:\s|=|\d)/);
    if (lessThan) {
      const column = (lessThan.index ?? 0) + (lessThan[1]?.length ?? 0) + 1;
      pushFinding(anomalies, finding(
        layout,
        "MDX-003",
        "error",
        lineNumber,
        column,
        "Unescaped '<' in prose may be parsed as JSX.",
        { character: "<" },
        { strategy: "escape-prose-character", targetField: "source", exampleSnippet: "x &lt; 10 or `x < 10`" }
      ));
    }

  }

  let braceDepth = 0;
  let openingBrace: { line: number; column: number } | undefined;
  for (let index = 0; index < layout.lines.length; index += 1) {
    const lineNumber = index + 1;
    if (layout.fencedLines.has(lineNumber)) continue;
    if (frontmatter.exists && lineNumber >= frontmatter.startLine && lineNumber <= frontmatter.endLine) continue;
    const content = (layout.lines[index] ?? "")
      .replace(/`[^`]*`/g, "")
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
      .replace(/<[^>]*>/g, "");
    for (let column = 0; column < content.length; column += 1) {
      if (content[column] === "{") {
        if (braceDepth === 0) openingBrace = { line: lineNumber, column: column + 1 };
        braceDepth += 1;
      } else if (content[column] === "}") {
        if (braceDepth === 0) {
          pushFinding(anomalies, finding(
            layout,
            "MDX-003",
            "error",
            lineNumber,
            column + 1,
            "Unmatched '}' in prose may be parsed as an MDX expression.",
            { character: "}" },
            { strategy: "repair-mdx-expression", targetField: "source", exampleSnippet: "Remove the literal brace or wrap the intended text in code." }
          ));
        } else {
          braceDepth -= 1;
          if (braceDepth === 0) openingBrace = undefined;
        }
      }
    }
  }
  if (braceDepth > 0 && openingBrace) {
    pushFinding(anomalies, finding(
      layout,
      "MDX-003",
      "error",
      openingBrace.line,
      openingBrace.column,
      "Unmatched '{' in prose may be parsed as an MDX expression.",
      { character: "{" },
      { strategy: "repair-mdx-expression", targetField: "source", exampleSnippet: "Close the expression or wrap the intended text in code." }
    ));
  }

  const imports = parseImports(layout);
  const headings = parseHeadings(layout);
  const components = componentNames(layout.lines, layout.fencedLines);
  for (const entry of imports) {
    if (entry.source.startsWith("./") || entry.source.startsWith("../")) {
      const candidates = extractRelativeCandidates(absolute, entry.source);
      const exists = await Promise.all(candidates.map(async (candidate) => {
        try { await stat(candidate); return true; } catch { return false; }
      }));
      if (!exists.some(Boolean)) {
        pushFinding(anomalies, finding(
          layout,
          "MDX-005",
          "error",
          entry.line,
          1,
          `Relative import "${entry.source}" cannot be resolved.`,
          { source: entry.source, candidates },
          { strategy: "repair-import-path", targetField: "import" }
        ));
      }
    }
  }

  const imported = new Set(imports.flatMap((entry) => entry.specifiers));
  const globals = new Set(options.globalComponents ?? []);
  for (const component of components.keys()) {
    if (!imported.has(component) && !globals.has(component)) {
      pushFinding(anomalies, finding(
        layout,
        "MDX-005",
        "error",
        1,
        1,
        `JSX component "${component}" has no matching import or global component declaration.`,
        { component },
        { strategy: "declare-component", targetField: "imports", exampleSnippet: `import { ${component} } from './${component}'` }
      ));
    }
  }
  for (const entry of imports) {
    for (const specifier of entry.specifiers) {
      if (/^[A-Z]/.test(specifier) && !components.has(specifier)) {
        pushFinding(anomalies, finding(
          layout,
          "MDX-005",
          "warning",
          entry.line,
          1,
          `Imported component "${specifier}" is not used.`,
          { component: specifier, source: entry.source },
          { strategy: "remove-unused-import", targetField: "imports" }
        ));
      }
    }
  }

  for (let index = 1; index < headings.length; index += 1) {
    const previous = headings[index - 1];
    const current = headings[index];
    if (previous && current && current.depth > previous.depth + 1) {
      pushFinding(anomalies, finding(
        layout,
        "MDX-006",
        "warning",
        current.line,
        1,
        `Heading level skips from h${previous.depth} to h${current.depth}: ${current.text}`,
        { previousDepth: previous.depth, currentDepth: current.depth },
        { strategy: "repair-heading-depth", targetField: "heading", exampleSnippet: `${"#".repeat(previous.depth + 1)} ${current.text}` }
      ));
    }
  }

  const validSlugs = new Set(headings.map((heading) => heading.slug));
  for (let index = 0; index < layout.lines.length; index += 1) {
    const lineNumber = index + 1;
    if (layout.fencedLines.has(lineNumber)) continue;
    const line = layout.lines[index] ?? "";
    for (const match of line.matchAll(/\[[^\]]+\]\(#([^)\s]+)\)/g)) {
      const slug = match[1]?.toLowerCase() ?? "";
      if (!validSlugs.has(slug)) {
        pushFinding(anomalies, finding(
          layout,
          "MDX-006",
          "warning",
          lineNumber,
          (match.index ?? 0) + 1,
          `Internal anchor "#${match[1] ?? ""}" has no matching heading.`,
          { anchor: match[1] ?? "", availableSlugs: [...validSlugs] },
          { strategy: "repair-anchor", targetField: "link" }
        ));
      }
    }
    for (const match of line.matchAll(/\[[^\]]+\]\(((?:\.\/|\.\.\/)[^)#?]+)(?:[?#][^)]+)?\)/g)) {
      const href = match[1] ?? "";
      const candidates = extractRelativeCandidates(absolute, href);
      const exists = await Promise.all(candidates.map(async (candidate) => {
        try { await stat(candidate); return true; } catch { return false; }
      }));
      if (!exists.some(Boolean)) {
        pushFinding(anomalies, finding(
          layout,
          "MDX-006",
          "warning",
          lineNumber,
          (match.index ?? 0) + 1,
          `Relative link "${href}" cannot be resolved.`,
          { href },
          { strategy: "repair-relative-link", targetField: "link" }
        ));
      }
    }
  }

  const body = compileBody(source, frontmatter);
  try {
    await compile({ value: body.value, path: absolute }, { development: false, jsx: true });
  } catch (error: unknown) {
    const value = error as { line?: number; column?: number; place?: { line?: number; column?: number }; reason?: string; message?: string };
    const line = (value.line ?? value.place?.line ?? 1) + body.lineOffset;
    const column = value.column ?? value.place?.column ?? 1;
    pushFinding(anomalies, finding(
      layout,
      "MDX-001",
      "error",
      line,
      column,
      `MDX compilation failed: ${value.reason ?? value.message ?? String(error)}`,
      { compiler: "@mdx-js/mdx" },
      { strategy: "repair-mdx-syntax", targetField: "source" }
    ));
  }

  const counts = {
    errorCount: anomalies.filter((item) => item.severity === "error").length,
    warningCount: anomalies.filter((item) => item.severity === "warning").length,
    infoCount: anomalies.filter((item) => item.severity === "info").length
  };
  return {
    schemaVersion: "1.0.0",
    scanId: `mdx-${targetHash.slice(0, 12)}`,
    domain: "mdx",
    provider: "MDX-X-RAY",
    targetPath: absolute,
    targetHash,
    scannedAt: new Date().toISOString(),
    summary: { targetCount: 1, ...counts },
    units: units(absolute),
    anomalies
  };
}

export function repairMdxSource(source: string, scan: ScanResult): { source: string; actions: string[] } {
  let lines = source.split(/\r?\n/);
  const patches = scan.anomalies
    .flatMap((anomaly) => anomaly.suggestedPatches ?? [])
    .filter((patch) => patch.op === "insert-blank-line-after-opening-jsx")
    .sort((left, right) => Number(right.arguments.line) - Number(left.arguments.line));
  const actions: string[] = [];
  for (const patch of patches) {
    const line = Number(patch.arguments.line);
    if (!Number.isInteger(line) || line < 1 || line > lines.length) continue;
    if ((lines[line] ?? "").trim() === "") continue;
    lines.splice(line, 0, "");
    actions.push(`MDX-002: inserted blank line after line ${line}`);
  }
  return { source: lines.join("\n"), actions };
}

export async function repairMdx(filePath: string, options: MdxScanOptions = {}): Promise<MdxRepairResult> {
  const before = await scanMdx(filePath, options);
  const original = await readFile(filePath, "utf8");
  const repair = repairMdxSource(original, before);
  if (repair.source !== original) await writeFile(filePath, repair.source, "utf8");
  return {
    before,
    after: await scanMdx(filePath, options),
    modified: repair.source !== original,
    actions: repair.actions
  };
}
