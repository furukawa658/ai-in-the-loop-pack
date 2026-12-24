import ts from "typescript";
import { exportTargets, sha256, sourceForTarget, type Project } from "./project.js";
import type { ApiExport } from "./types.js";

const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });

function print(node: ts.Node | undefined): string {
  return node ? printer.printNode(ts.EmitHint.Unspecified, node, node.getSourceFile()).replace(/\s+/g, " ") : "";
}

function callable(node: ts.SignatureDeclaration): string {
  const types = node.typeParameters?.map(print).join(", ");
  return `${types ? `<${types}>` : ""}(${node.parameters.map(print).join(", ")}): ${print(node.type) || "inferred"}`;
}

function member(node: ts.ClassElement): string | undefined {
  if (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Private || (node.name && ts.isPrivateIdentifier(node.name))) return undefined;
  const modifiers = ts.canHaveModifiers(node) ? (ts.getModifiers(node) ?? []).map(print).join(" ") : "";
  const name = node.name ? print(node.name) : "constructor";
  if (ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) || ts.isAccessor(node)) return `${modifiers} ${ts.SyntaxKind[node.kind]} ${name}${callable(node)}`;
  if (ts.isPropertyDeclaration(node)) return `${modifiers} ${name}${node.questionToken ? "?" : ""}: ${print(node.type) || "inferred"}`;
  return print(node);
}

function signature(declaration: ts.Declaration): string {
  if (ts.isFunctionDeclaration(declaration)) return callable(declaration);
  if (ts.isClassDeclaration(declaration)) {
    const heritage = declaration.heritageClauses?.map(print).join(" ") ?? "";
    return `${heritage} { ${declaration.members.map(member).filter(Boolean).join("; ")} }`;
  }
  if (ts.isVariableDeclaration(declaration)) {
    if (declaration.type) return print(declaration.type);
    const value = declaration.initializer;
    if (value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))) return callable(value);
    return value && ts.isLiteralExpression(value) ? print(value) : "inferred";
  }
  if (ts.isExportAssignment(declaration)) {
    const value = declaration.expression;
    if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return callable(value);
    return ts.isLiteralExpression(value) ? print(value) : "inferred";
  }
  if (ts.isObjectLiteralExpression(declaration)) return "inferred";
  return ts.isSourceFile(declaration) ? "module" : print(declaration);
}

function bounded(value: string): string {
  return value.length <= 300 ? value : `${value.slice(0, 300)}#${sha256(value).slice(0, 16)}`;
}

export function apiSurface(project: Project): ApiExport[] {
  const output: ApiExport[] = [];
  const { checker } = project;
  for (const info of project.packages) {
    const declared = info.manifest.exports;
    const subpaths = declared && typeof declared === "object" && Object.keys(declared).some((key) => key.startsWith("."))
      ? Object.keys(declared).filter((key) => !key.includes("*"))
      : ["."];
    for (const entry of subpaths) {
      let file: string | undefined;
      for (const target of exportTargets(info.manifest, entry) ?? []) {
        file = sourceForTarget(project.files, info.dir, target);
        if (file) break;
      }
      const source = file ? project.program.getSourceFile(file) : undefined;
      const moduleSymbol = source ? checker.getSymbolAtLocation(source) : undefined;
      if (!moduleSymbol) continue;
      for (const exported of checker.getExportsOfModule(moduleSymbol)) {
        let symbol = exported;
        const seen = new Set<ts.Symbol>();
        while (symbol.flags & ts.SymbolFlags.Alias && !seen.has(symbol)) {
          seen.add(symbol);
          symbol = checker.getAliasedSymbol(symbol);
        }
        const declarations = symbol.declarations ?? [];
        output.push({
          package: info.name,
          entry,
          name: exported.name,
          kind: declarations[0] ? ts.SyntaxKind[declarations[0].kind] : "external",
          signature: bounded(declarations.map(signature).join(" | "))
        });
      }
    }
  }
  const key = (item: ApiExport): string => `${item.package}\n${item.entry}\n${item.name}`;
  return output.sort((left, right) => key(left) < key(right) ? -1 : 1);
}
