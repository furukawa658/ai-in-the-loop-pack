import path from "node:path";
import ts from "typescript";
import { collectImports } from "./graph.js";
import { declarations } from "./map.js";
import { loadProject, posix, type Project } from "./project.js";

export interface ImpactReference {
  file: string;
  line: number;
  column: number;
  kind: "call" | "import" | "export" | "type" | "reference";
  enclosing: string;
  text: string;
}

export interface ImpactResult {
  root: string;
  targetHash: string;
  symbol: string;
  definition: { file: string; line: number; endLine: number; text: string };
  references: ImpactReference[];
  callers: string[];
  dependentFiles: string[];
  tests: string[];
  editBoundary: Array<{ file: string; startLine: number; endLine: number }>;
  limitations: string[];
}

function findDeclaration(source: ts.SourceFile, symbol: string): { node: ts.Declaration; name: ts.Node } {
  const [top = "", memberName] = symbol.split(".");
  const all = declarations(source);
  const found = all.find((item) => item.name === top);
  const unknown = (): Error => new Error(`TSX_SYMBOL: "${symbol}" is not declared in this file. Declared: ${all.map((item) => item.name).join(", ") || "none"}`);
  if (!found) throw unknown();
  let node = found.node;
  if (memberName !== undefined) {
    const members: readonly ts.Declaration[] = ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node) ? node.members : [];
    const member = members.find((item) => ts.getNameOfDeclaration(item)?.getText(source) === memberName);
    if (!member) throw unknown();
    node = member;
  }
  return { node, name: ts.getNameOfDeclaration(node) ?? node };
}

function nodeAt(source: ts.SourceFile, position: number): ts.Node {
  let current: ts.Node = source;
  for (;;) {
    const child: ts.Node | undefined = ts.forEachChild(current, (item) => item.getStart(source) <= position && position < item.getEnd() ? item : undefined);
    if (!child) return current;
    current = child;
  }
}

function classify(node: ts.Node): ImpactReference["kind"] {
  let expression = node;
  if (ts.isPropertyAccessExpression(expression.parent) && expression.parent.name === expression) expression = expression.parent;
  const parent = expression.parent;
  if (ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent)) return "import";
  if (ts.isExportSpecifier(parent)) return "export";
  if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === expression) return "call";
  if ((ts.isJsxOpeningElement(parent) || ts.isJsxSelfClosingElement(parent)) && parent.tagName === expression) return "call";
  if (ts.isDecorator(parent)) return "call";
  return ts.isTypeReferenceNode(parent) || ts.isQualifiedName(parent) || ts.isExpressionWithTypeArguments(parent) ? "type" : "reference";
}

function enclosing(node: ts.Node): { name: string; range: ts.Node } {
  const names: string[] = [];
  let range: ts.Node | undefined;
  for (let current: ts.Node | undefined = node; current && !ts.isSourceFile(current); current = current.parent) {
    const named = ts.isFunctionDeclaration(current) || ts.isMethodDeclaration(current) || ts.isClassDeclaration(current)
      || (ts.isVariableDeclaration(current) && ts.isSourceFile(current.parent.parent.parent));
    if (named) {
      const name = ts.getNameOfDeclaration(current as ts.Declaration)?.getText();
      if (name) names.unshift(name);
    }
    if (!range && (ts.isMethodDeclaration(current) || ts.isSourceFile(current.parent))) range = current;
  }
  return { name: names.join(".") || "module", range: range ?? node };
}

function lines(source: ts.SourceFile, node: ts.Node): { startLine: number; endLine: number } {
  return {
    startLine: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
    endLine: source.getLineAndCharacterOfPosition(node.getEnd()).line + 1
  };
}

function merge(ranges: ImpactResult["editBoundary"]): ImpactResult["editBoundary"] {
  const sorted = [...ranges].sort((left, right) => left.file === right.file ? left.startLine - right.startLine : left.file < right.file ? -1 : 1);
  const output: ImpactResult["editBoundary"] = [];
  for (const range of sorted) {
    const last = output[output.length - 1];
    if (last && last.file === range.file && range.startLine <= last.endLine + 1) last.endLine = Math.max(last.endLine, range.endLine);
    else output.push({ ...range });
  }
  return output;
}

function dependents(project: Project, seeds: Iterable<string>): Set<string> {
  const reverse = new Map<string, string[]>();
  for (const edge of [...collectImports(project).values()].flat()) {
    if (!edge.to) continue;
    const list = reverse.get(edge.to) ?? [];
    list.push(edge.from);
    reverse.set(edge.to, list);
  }
  const seen = new Set(seeds);
  const queue = [...seen];
  while (queue.length > 0) {
    for (const from of reverse.get(queue.shift() as string) ?? []) {
      if (!seen.has(from)) {
        seen.add(from);
        queue.push(from);
      }
    }
  }
  return seen;
}

export function impactTypescript(target: string, filePath: string, symbol: string): ImpactResult {
  const project = loadProject(target);
  const file = posix(path.resolve(project.root, filePath));
  const source = project.files.has(file) ? project.program.getSourceFile(file) : undefined;
  if (!source) throw new Error("TSX_FILE: filePath must be a TypeScript source file inside the project directory.");
  if (!symbol.trim()) throw new Error("TSX_SYMBOL: symbol is required.");
  const declaration = findDeclaration(source, symbol.trim());
  const relative = (value: string): string => project.files.get(value)?.relative ?? value;
  const namePosition = declaration.name.getStart(source);
  const definition = { file: relative(file), ...lines(source, declaration.node) };

  const references: ImpactReference[] = [];
  const boundary: ImpactResult["editBoundary"] = [{ file: definition.file, startLine: definition.startLine, endLine: definition.endLine }];
  const touched = new Set([file]);
  const seen = new Set([`${file}:${namePosition}`]);
  for (const group of project.service.findReferences(file, namePosition) ?? []) {
    for (const reference of group.references) {
      const id = `${reference.fileName}:${reference.textSpan.start}`;
      const current = project.program.getSourceFile(reference.fileName);
      if (seen.has(id) || !current) continue;
      seen.add(id);
      const node = nodeAt(current, reference.textSpan.start);
      const position = current.getLineAndCharacterOfPosition(reference.textSpan.start);
      const owner = enclosing(node);
      touched.add(reference.fileName);
      boundary.push({ file: relative(reference.fileName), ...lines(current, owner.range) });
      references.push({
        file: relative(reference.fileName),
        line: position.line + 1,
        column: position.character + 1,
        kind: classify(node),
        enclosing: owner.name,
        text: (current.text.split("\n")[position.line] ?? "").trim().slice(0, 160)
      });
    }
  }
  references.sort((left, right) => left.file === right.file ? left.line - right.line || left.column - right.column : left.file < right.file ? -1 : 1);

  const affected = dependents(project, touched);
  const text = declaration.node.getText(source);
  return {
    root: project.root,
    targetHash: project.hash,
    symbol: symbol.trim(),
    definition: { file: definition.file, line: definition.startLine, endLine: definition.endLine, text: text.length > 4000 ? `${text.slice(0, 4000)}\n// truncated` : text },
    references,
    callers: [...new Set(references.filter((item) => item.kind === "call").map((item) => `${item.file}#${item.enclosing}`))],
    dependentFiles: [...affected].filter((item) => item !== file).map(relative).sort(),
    tests: [...affected].filter((item) => project.files.get(item)?.isTest).map(relative).sort(),
    editBoundary: merge(boundary),
    limitations: [...project.limitations, "Angular templates, string-based lookups, and runtime reflection are not traced."]
  };
}

export function symbolAt(target: string, filePath: string, line: number): string | undefined {
  const file = posix(path.resolve(filePath));
  const source = ts.createSourceFile(file, ts.sys.readFile(file) ?? "", ts.ScriptTarget.Latest, true);
  const covering = declarations(source).filter((item) => {
    const range = lines(source, item.node);
    return range.startLine <= line && line <= range.endLine;
  })[0];
  if (!covering) return undefined;
  const node = covering.node;
  if (ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)) {
    const member = [...node.members].find((item: ts.Declaration) => {
      const range = lines(source, item);
      return range.startLine <= line && line <= range.endLine;
    });
    const name = member ? ts.getNameOfDeclaration(member as ts.Declaration)?.getText(source) : undefined;
    if (name) return `${covering.name}.${name}`;
  }
  return covering.name;
}
