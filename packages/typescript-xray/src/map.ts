import path from "node:path";
import ts from "typescript";
import { collectImports, findCycles } from "./graph.js";
import { loadProject } from "./project.js";

export interface SymbolEntry {
  name: string;
  kind: string;
  line: number;
  exported: boolean;
}

export interface MapOptions {
  filter?: string;
  maxFiles?: number;
}

const HINTS: Array<[RegExp, string]> = [
  [/^react($|\/|-dom)/, "react"],
  [/^@angular\//, "angular"],
  [/^next($|\/)/, "next"],
  [/^express$/, "express"],
  [/^@nestjs\//, "nestjs"],
  [/^vscode$/, "vscode"],
  [/^zod($|\/)/, "zod"],
  [/^rxjs($|\/)/, "rxjs"]
];

export function declarations(source: ts.SourceFile): Array<{ name: string; node: ts.Declaration; statement: ts.Statement }> {
  const output: Array<{ name: string; node: ts.Declaration; statement: ts.Statement }> = [];
  const binding = (name: ts.BindingName, node: ts.Declaration, statement: ts.Statement): void => {
    if (ts.isIdentifier(name)) output.push({ name: name.text, node, statement });
    else for (const element of name.elements) if (ts.isBindingElement(element)) binding(element.name, element, statement);
  };
  for (const statement of source.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const item of statement.declarationList.declarations) binding(item.name, item, statement);
    } else if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement)
      || ts.isTypeAliasDeclaration(statement) || ts.isEnumDeclaration(statement) || ts.isModuleDeclaration(statement)) {
      output.push({ name: statement.name?.text ?? "default", node: statement, statement });
    }
  }
  return output;
}

export function mapTypescript(target: string, options: MapOptions = {}): unknown {
  const project = loadProject(target);
  const imports = collectImports(project);
  const relative = (file: string): string => project.files.get(file)?.relative ?? file;
  const limit = Math.max(1, Math.min(2000, options.maxFiles ?? 200));
  const selected = [...project.files.values()].filter((entry) => !options.filter || entry.relative.includes(options.filter));
  const frameworks = new Set<string>();
  for (const edge of [...imports.values()].flat()) {
    for (const [pattern, name] of HINTS) if (pattern.test(edge.specifier)) frameworks.add(name);
  }
  const files = selected.slice(0, limit).map((entry) => {
    const source = project.program.getSourceFile(entry.file) as ts.SourceFile;
    const moduleSymbol = project.checker.getSymbolAtLocation(source);
    const exports = moduleSymbol ? project.checker.getExportsOfModule(moduleSymbol).map((symbol) => symbol.name).sort() : [];
    const symbols: SymbolEntry[] = declarations(source).map((item) => ({
      name: item.name,
      kind: ts.SyntaxKind[item.node.kind].replace(/Declaration$/, ""),
      line: source.getLineAndCharacterOfPosition(item.node.getStart(source)).line + 1,
      exported: exports.includes(item.name) || (ts.getCombinedModifierFlags(item.node) & ts.ModifierFlags.Export) !== 0
    }));
    const edges = imports.get(entry.file) ?? [];
    return {
      file: entry.relative,
      package: entry.packageName,
      isTest: entry.isTest,
      exports,
      imports: [...new Set(edges.map((edge) => edge.to ? relative(edge.to) : edge.specifier))],
      symbols
    };
  });
  return {
    root: project.root,
    targetHash: project.hash,
    totals: { files: project.files.size, matched: selected.length, returned: files.length, tests: selected.filter((entry) => entry.isTest).length },
    truncated: selected.length > files.length,
    packages: project.packages.map((item) => ({ name: item.name, directory: path.posix.relative(project.root, item.dir) || "." })),
    frameworks: [...frameworks].sort(),
    cycles: findCycles(imports).map((cycle) => cycle.path.map(relative)),
    files,
    limitations: project.limitations
  };
}
