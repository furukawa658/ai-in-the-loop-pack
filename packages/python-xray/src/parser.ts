import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { SyntaxNode } from "@lezer/common";
import { parser } from "@lezer/python";
import type { PythonImport, PythonModuleInfo, PythonSymbol } from "./types.js";

const IGNORED_DIRECTORIES = new Set([
  ".git",
  ".venv",
  "venv",
  "__pycache__",
  ".mypy_cache",
  ".pytest_cache",
  ".ruff_cache",
  "node_modules",
  "dist",
  "dist-ts",
  "build",
  ".eggs"
]);

export interface CollectPythonOptions {
  maxFiles?: number;
  targetSubdir?: string;
}

export async function collectPythonFiles(rootDir: string, options: CollectPythonOptions = {}): Promise<string[]> {
  const absoluteRoot = path.resolve(rootDir);
  const base = options.targetSubdir ? path.resolve(absoluteRoot, options.targetSubdir) : absoluteRoot;
  const maxFiles = options.maxFiles ?? 500;
  const files: string[] = [];

  async function visit(current: string): Promise<void> {
    if (files.length >= maxFiles) return;
    const target = await stat(current).catch(() => undefined);
    if (!target) return;
    if (target.isFile()) {
      if (current.toLowerCase().endsWith(".py")) files.push(current);
      return;
    }
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (IGNORED_DIRECTORIES.has(entry.name)) continue;
      const child = path.join(current, entry.name);
      if (entry.isDirectory()) await visit(child);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(".py")) files.push(child);
      if (files.length >= maxFiles) break;
    }
  }

  await visit(base);
  return files.sort();
}

export function toModuleName(rootDir: string, filePath: string): string {
  const relative = path.relative(path.resolve(rootDir), path.resolve(filePath)).replace(/\\/g, "/");
  return relative
    .replace(/\/__init__\.py$/, "")
    .replace(/\.py$/, "")
    .replace(/\//g, ".");
}

function lineAt(source: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset; index += 1) {
    if (source.charCodeAt(index) === 10) line += 1;
  }
  return line;
}

function endLineAt(source: string, offset: number): number {
  return lineAt(source, Math.max(0, offset - 1));
}

function nearestAncestor(node: SyntaxNode, name: string): SyntaxNode | undefined {
  let current = node.parent;
  while (current) {
    if (current.name === name) return current;
    current = current.parent;
  }
  return undefined;
}

function directName(node: SyntaxNode, source: string): string | undefined {
  const child = node.getChild("VariableName");
  return child ? source.slice(child.from, child.to) : undefined;
}

function walk(node: SyntaxNode, visit: (node: SyntaxNode) => void): void {
  visit(node);
  let child = node.firstChild;
  while (child) {
    walk(child, visit);
    child = child.nextSibling;
  }
}

function normalizeSignature(source: string): string {
  return source
    .replace(/\s+/g, " ")
    .replace(/\s+([,():])/g, "$1")
    .trim();
}

function parseImport(source: string, line: number, isFunctionScoped: boolean): PythonImport | undefined {
  const fromMatch = source.match(/^from\s+([.A-Za-z0-9_]+)\s+import\s+(.+)$/s);
  if (fromMatch) {
    const moduleName = fromMatch[1] ?? "";
    const importedNames = (fromMatch[2] ?? "")
      .replace(/[()]/g, "")
      .split(",")
      .map((value) => value.trim().split(/\s+as\s+/)[0] ?? "")
      .filter((value) => value.length > 0);
    return { module: moduleName, names: importedNames, line, isFunctionScoped };
  }
  const importMatch = source.match(/^import\s+(.+)$/s);
  if (importMatch) {
    const names = (importMatch[1] ?? "")
      .split(",")
      .map((value) => value.trim().split(/\s+as\s+/)[0] ?? "")
      .filter((value) => value.length > 0);
    return { module: names[0] ?? "", names: [], line, isFunctionScoped };
  }
  return undefined;
}

function frameworkForModule(moduleName: string): string | undefined {
  const base = moduleName.split(".")[0] ?? "";
  if (["fastapi", "pydantic", "sqlalchemy", "typer", "pytest", "httpx", "django", "flask"].includes(base)) return base;
  return undefined;
}

export async function parsePythonModule(rootDir: string, filePath: string, sourceText?: string): Promise<PythonModuleInfo> {
  const absolutePath = path.resolve(filePath);
  const source = sourceText ?? await readFile(absolutePath, "utf8");
  const tree = parser.parse(source);
  const imports: PythonImport[] = [];
  const symbols: PythonSymbol[] = [];
  const calls: PythonModuleInfo["calls"] = [];
  const frameworks = new Set<string>();
  const parseErrors: string[] = [];

  walk(tree.topNode, (node) => {
    const nodeSource = source.slice(node.from, node.to);
    if (node.name === "⚠") {
      parseErrors.push(`Syntax error near line ${lineAt(source, node.from)}`);
      return;
    }
    if (node.name === "ImportStatement") {
      const parsed = parseImport(nodeSource.trim(), lineAt(source, node.from), Boolean(nearestAncestor(node, "FunctionDefinition")));
      if (parsed) {
        imports.push(parsed);
        const framework = frameworkForModule(parsed.module.replace(/^\.+/, ""));
        if (framework) frameworks.add(framework);
      }
      return;
    }
    if (node.name === "ClassDefinition") {
      const name = directName(node, source);
      const body = node.getChild("Body");
      if (name) {
        symbols.push({
          name,
          kind: "class",
          signature: normalizeSignature(source.slice(node.from, body?.from ?? node.to)),
          line: lineAt(source, node.from),
          endLine: endLineAt(source, node.to),
          decorators: []
        });
      }
      return;
    }
    if (node.name === "FunctionDefinition") {
      const name = directName(node, source);
      const parentClass = nearestAncestor(node, "ClassDefinition");
      const className = parentClass ? directName(parentClass, source) : undefined;
      const body = node.getChild("Body");
      const asyncFunction = node.getChild("async") !== null;
      if (name) {
        symbols.push({
          name: className ? `${className}.${name}` : name,
          kind: className ? (asyncFunction ? "async_method" : "method") : (asyncFunction ? "async_function" : "function"),
          signature: normalizeSignature(source.slice(node.from, body?.from ?? node.to)),
          line: lineAt(source, node.from),
          endLine: endLineAt(source, node.to),
          decorators: [],
          parentClass: className
        });
      }
      return;
    }
    if (node.name === "CallExpression") {
      const argList = node.getChild("ArgList");
      const callee = source.slice(node.from, argList?.from ?? node.to).trim();
      if (!callee) return;
      const functionNode = nearestAncestor(node, "FunctionDefinition");
      const functionName = functionNode ? directName(functionNode, source) : undefined;
      const classNode = functionNode ? nearestAncestor(functionNode, "ClassDefinition") : nearestAncestor(node, "ClassDefinition");
      const className = classNode ? directName(classNode, source) : undefined;
      calls.push({
        name: callee,
        line: lineAt(source, node.from),
        caller: functionName ? (className ? `${className}.${functionName}` : functionName) : "<module>"
      });
    }
  });

  const relPath = path.relative(path.resolve(rootDir), absolutePath).replace(/\\/g, "/");
  return {
    filePath: absolutePath,
    relPath,
    moduleName: toModuleName(rootDir, absolutePath),
    lineCount: source.length === 0 ? 0 : source.split(/\r?\n/).length,
    imports,
    symbols,
    calls,
    frameworks: [...frameworks].sort(),
    parseErrors
  };
}
