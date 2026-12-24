import type { XrayAnomaly, XraySeverity } from "@ai-in-the-loop/xray-core";
import ts from "typescript";
import { apiSurface } from "./api.js";
import { frameworkFindings } from "./frameworks.js";
import { collectImports, findCycles, hasDecorators, type ImportEdge } from "./graph.js";
import { exportTargetCount, exportTargets, importTargetCount, loadProject, packageFor, sha256, type Project } from "./project.js";
import type { TextEdit, TypescriptReport } from "./types.js";

interface Finding {
  code: string;
  severity: XraySeverity;
  file: string;
  position: number;
  key: string;
  message: string;
  hint: string;
  evidence: XrayAnomaly["evidence"];
  edits?: TextEdit[];
}

function edit(project: Project, file: string, start: number, end: number, replacement: string): TextEdit {
  return { file, fileHash: project.files.get(file)?.hash ?? "", start, end, replacement };
}

function inertStatement(statement: ts.Statement): boolean {
  if (ts.isImportDeclaration(statement)) return statement.importClause !== undefined;
  if (ts.isExportDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement) || ts.isFunctionDeclaration(statement)) return true;
  if (ts.isClassDeclaration(statement)) {
    // `extends` is evaluated on load: it can run code, or hit a temporal dead zone once the load order changes.
    return !hasDecorators(statement) && !statement.heritageClauses?.some((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)
      && statement.members.every((member) => !ts.isClassStaticBlockDeclaration(member)
      && !(member.name && ts.isComputedPropertyName(member.name))
      && !(ts.isPropertyDeclaration(member) && member.initializer && ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static));
  }
  if (!ts.isVariableStatement(statement)) return false;
  return statement.declarationList.declarations.every(({ name, initializer }) => ts.isIdentifier(name) && (!initializer || ts.isLiteralExpression(initializer)
    || ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)
    || initializer.kind === ts.SyntaxKind.TrueKeyword || initializer.kind === ts.SyntaxKind.FalseKeyword));
}

/** Whether a module and everything it loads can be skipped without losing a load-time side effect. */
function inert(project: Project, imports: Map<string, ImportEdge[]>, start: string): boolean {
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (!project.program.getSourceFile(file)?.statements.every(inertStatement)) return false;
    for (const edge of imports.get(file) ?? []) {
      const syntacticValueImport = ts.isImportDeclaration(edge.node) && edge.node.importClause !== undefined && !edge.node.importClause.isTypeOnly;
      if (!edge.runtime && !syntacticValueImport) continue;
      if (hasMultipleImportTargets(project, edge) || !edge.to) return false;
      if (!seen.has(edge.to)) {
        seen.add(edge.to);
        queue.push(edge.to);
      }
    }
  }
  return true;
}

function hasMultipleImportTargets(project: Project, edge: ImportEdge): boolean {
  if (edge.specifier.startsWith("#")) {
    const owner = project.packageScopes
      .filter((item) => edge.from.startsWith(`${item.dir}/`))
      .sort((left, right) => right.dir.length - left.dir.length)[0];
    return owner ? importTargetCount(owner.manifest, edge.specifier) > 1 : false;
  }
  const match = packageFor(project.packages, edge.specifier);
  return match ? exportTargetCount(match.info.manifest, match.subpath) > 1 : false;
}

/** Only `import { A } from` / `import A from` can take a statement-level `type` without changing meaning. */
function typeOnlyEdit(project: Project, imports: Map<string, ImportEdge[]>, edge: ImportEdge): TextEdit | undefined {
  const node = edge.node;
  if (!edge.runtime || !edge.typeUsageOnly || !ts.isImportDeclaration(node)) return undefined;
  const clause = node.importClause;
  const options = project.files.get(edge.from)?.options;
  if (!clause || options?.verbatimModuleSyntax !== true || options.emitDecoratorMetadata === true) return undefined;
  if (clause.name && clause.namedBindings) return undefined;
  if (clause.namedBindings && ts.isNamedImports(clause.namedBindings) && clause.namedBindings.elements.some((element) => element.isTypeOnly)) return undefined;
  const source = node.getSourceFile();
  const start = node.getStart(source);
  if (!source.text.startsWith("import", start) || !edge.to || hasMultipleImportTargets(project, edge) || !inert(project, imports, edge.to)) return undefined;
  return edit(project, edge.from, start + "import".length, start + "import".length, " type");
}

function graphFindings(project: Project, imports: Map<string, ImportEdge[]>): Finding[] {
  const findings: Finding[] = [];
  const relative = (file: string): string => project.files.get(file)?.relative ?? file;

  for (const cycle of findCycles(imports)) {
    const first = cycle.members[0] as string;
    const members = new Set(cycle.members);
    const edits = cycle.members.flatMap((file) => (imports.get(file) ?? [])
      .filter((item) => item.to && members.has(item.to))
      .flatMap((item) => typeOnlyEdit(project, imports, item) ?? []));
    const route = cycle.path.map(relative);
    const opening = (imports.get(first) ?? []).find((item) => item.runtime && item.to === cycle.path[1]);
    findings.push({
      code: "TS-001",
      severity: "warning",
      file: first,
      position: opening?.node.getStart() ?? 0,
      key: cycle.members.map(relative).join("|"),
      message: `Runtime circular import across ${cycle.members.length} file(s): ${route.join(" -> ")}`,
      hint: "Move the shared declaration to a module that neither side imports back, or import types with `import type`.",
      evidence: { cycle: route, members: cycle.members.map(relative) },
      edits
    });
  }

  for (const [file, edges] of imports) {
    const entry = project.files.get(file);
    if (!entry) continue;
    for (const item of edges) {
      const target = item.to ? project.files.get(item.to) : undefined;
      if (item.specifier.startsWith(".") && target && !entry.isTest && entry.packageName && target.packageName && entry.packageName !== target.packageName) {
        findings.push({
          code: "TS-002",
          severity: "warning",
          file,
          position: item.literal.getStart(),
          key: item.specifier,
          message: `Relative import crosses from package "${entry.packageName}" into "${target.packageName}".`,
          hint: "Import through the package name and its public exports.",
          evidence: { specifier: item.specifier, fromPackage: entry.packageName, toPackage: target.packageName }
        });
      }
      if (item.specifier.startsWith(".") || project.isAlias(item.specifier, file)) continue;
      const match = packageFor(project.packages, item.specifier);
      if (match && match.subpath !== "." && match.info.manifest.exports !== undefined && !exportTargets(match.info.manifest, match.subpath)) {
        findings.push({
          code: "TS-003",
          severity: "error",
          file,
          position: item.literal.getStart(),
          key: item.specifier,
          message: `"${item.specifier}" is not exposed by the exports field of "${match.info.name}".`,
          hint: "Import a declared entry point or add the subpath to the package exports.",
          evidence: { specifier: item.specifier, package: match.info.name, subpath: match.subpath }
        });
      }
    }
  }
  return findings;
}

function fileFindings(project: Project): Finding[] {
  const findings: Finding[] = [];
  for (const [file, entry] of project.files) {
    const source = project.program.getSourceFile(file);
    if (!source) continue;
    const syntax = project.program.getSyntacticDiagnostics(source)[0];
    if (syntax) {
      findings.push({
        code: "TS-000",
        severity: "error",
        file,
        position: syntax.start ?? 0,
        key: "syntax",
        message: `Syntax error; analysis of this file is incomplete: ${ts.flattenDiagnosticMessageText(syntax.messageText, " ")}`,
        hint: "Fix the syntax error and scan again. The file is never repaired automatically.",
        evidence: {}
      });
      continue;
    }
    for (const item of frameworkFindings(project.checker, source)) {
      findings.push({
        code: item.code,
        severity: "warning",
        file,
        position: item.node.getStart(source),
        key: item.key,
        message: item.message,
        hint: item.hint,
        evidence: item.evidence,
        edits: item.edit && entry.writable ? [edit(project, file, item.edit.start, item.edit.end, item.edit.replacement)] : []
      });
    }
  }
  return findings;
}

export function analyze(target: string): { project: Project; imports: Map<string, ImportEdge[]>; report: TypescriptReport } {
  const project = loadProject(target);
  const imports = collectImports(project);
  const occurrences = new Map<string, number>();
  const anomalies: XrayAnomaly[] = [...graphFindings(project, imports), ...fileFindings(project)]
    .sort((left, right) => left.file === right.file ? left.position - right.position : left.file < right.file ? -1 : 1)
    .map((finding) => {
      const entry = project.files.get(finding.file);
      const relative = entry?.relative ?? finding.file;
      const base = `${finding.code}|${relative}|${finding.key}`;
      const occurrence = occurrences.get(base) ?? 0;
      occurrences.set(base, occurrence + 1);
      const identity = `${base}|${occurrence}`;
      const id = `${finding.code}:${sha256(identity).slice(0, 16)}`;
      const location = project.program.getSourceFile(finding.file)?.getLineAndCharacterOfPosition(finding.position);
      const writable = (finding.edits ?? []).filter((item) => project.files.get(item.file)?.writable);
      return {
        id,
        code: finding.code,
        severity: finding.severity,
        unitIndex: 0,
        targetIds: [identity],
        message: finding.message,
        evidence: { ...finding.evidence, file: relative },
        location: { line: (location?.line ?? 0) + 1, column: (location?.character ?? 0) + 1 },
        remediationHint: finding.hint,
        review: writable.length > 0
          ? { disposition: "automatic" as const, reason: "A bounded deterministic edit is available." }
          : { disposition: "ai_review" as const, reason: "No safe automatic edit; a person or agent must decide." },
        suggestedPatches: writable.map((item, index) => ({
          id: `${id}:${index}`,
          signature: sha256(JSON.stringify(item)),
          anomalyId: id,
          op: finding.code === "TS-001" ? "mark_type_only_import" : "insert_effect_cleanup",
          unitIndex: 0,
          targetId: identity,
          arguments: { ...item },
          rationale: finding.hint
        }))
      };
    });

  const count = (severity: XraySeverity): number => anomalies.filter((item) => item.severity === severity).length;
  const report: TypescriptReport = {
    schemaVersion: "1.0.0",
    scanId: `typescript-xray-${project.hash.slice(0, 16)}`,
    domain: "typescript",
    provider: "typescript-xray",
    targetPath: project.root,
    targetHash: project.hash,
    scannedAt: new Date().toISOString(),
    summary: { targetCount: project.files.size, errorCount: count("error"), warningCount: count("warning"), infoCount: count("info") },
    units: [{ index: 0, name: "project", hidden: false, sourcePath: project.root, shapes: [], metrics: { files: project.files.size, packages: project.packages.length } }],
    anomalies,
    apiSurface: apiSurface(project),
    limitations: [
      ...project.limitations,
      "Type errors and lint rules are out of scope; run tsc and ESLint for those.",
      "Angular templates, string-based lookups, and runtime reflection are not analyzed.",
      "API signatures compare declared annotations; inferred types are not expanded."
    ]
  };
  return { project, imports, report };
}

export function scanTypescript(target: string): TypescriptReport {
  return analyze(target).report;
}
