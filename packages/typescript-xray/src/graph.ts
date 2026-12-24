import ts from "typescript";
import type { Project } from "./project.js";

export interface ImportEdge {
  from: string;
  specifier: string;
  to?: string;
  node: ts.Node;
  literal: ts.StringLiteralLike;
  /** The import survives compilation and is evaluated when the module loads. */
  runtime: boolean;
  typeUsageOnly: boolean;
}

/** Pre-order traversal without recursion, so long expression chains cannot overflow the stack. */
export function walkNodes(root: ts.Node, visit: (node: ts.Node) => boolean | void): void {
  const stack: ts.Node[] = [root];
  while (stack.length > 0) {
    const node = stack.pop() as ts.Node;
    if (visit(node) === false) continue;
    const children: ts.Node[] = [];
    ts.forEachChild(node, (child) => { children.push(child); });
    for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index] as ts.Node);
  }
}

function isTypePosition(node: ts.Node): boolean {
  for (let current = node; current.parent; current = current.parent) {
    const parent = current.parent;
    if (ts.isExpressionWithTypeArguments(parent)) {
      // Outside a heritage clause this is an instantiation expression such as `make<string>`, which is a value.
      if (!ts.isHeritageClause(parent.parent)) return false;
      return !(parent.parent.token === ts.SyntaxKind.ExtendsKeyword && ts.isClassLike(parent.parent.parent));
    }
    if (ts.isTypeNode(parent)) return true;
    if (ts.isStatement(parent)) return ts.isInterfaceDeclaration(parent) || ts.isTypeAliasDeclaration(parent);
  }
  return false;
}

function bindings(clause: ts.ImportClause): ts.Identifier[] {
  const names: ts.Identifier[] = clause.name ? [clause.name] : [];
  const named = clause.namedBindings;
  if (named && ts.isNamespaceImport(named)) names.push(named.name);
  if (named && ts.isNamedImports(named)) names.push(...named.elements.filter((element) => !element.isTypeOnly).map((element) => element.name));
  return names;
}

/** Names that classic JSX emit references without an identifier in the source. */
function jsxFactories(source: ts.SourceFile, options: ts.CompilerOptions): string[] {
  let jsx = false;
  walkNodes(source, (node) => { jsx ||= ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node); });
  if (!jsx) return [];
  const pragmas = [...source.text.matchAll(/@jsx(?:Frag)?\s+([A-Za-z_$][\w$]*)/g)].map((match) => match[1] as string);
  const automatic = options.jsx === ts.JsxEmit.ReactJSX || options.jsx === ts.JsxEmit.ReactJSXDev;
  if (automatic) return pragmas;
  const configured = [options.jsxFactory, options.jsxFragmentFactory, options.reactNamespace ?? "React"]
    .flatMap((name) => name ? [name.split(".")[0] as string] : []);
  return [...pragmas, ...configured];
}

function importUsage(source: ts.SourceFile, checker: ts.TypeChecker, options: ts.CompilerOptions): { value: Set<ts.Symbol>; type: Set<ts.Symbol> } {
  const imported = new Map<string, ts.Symbol>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !statement.importClause) continue;
    for (const name of bindings(statement.importClause)) {
      const symbol = checker.getSymbolAtLocation(name);
      if (symbol) imported.set(name.text, symbol);
    }
  }
  const value = new Set<ts.Symbol>();
  const type = new Set<ts.Symbol>();
  if (imported.size === 0) return { value, type };
  for (const name of jsxFactories(source, options)) {
    const symbol = imported.get(name);
    if (symbol) value.add(symbol);
  }
  walkNodes(source, (node) => {
    if (ts.isImportDeclaration(node)) return false;
    if (ts.isExportSpecifier(node)) {
      const declaration = node.parent.parent;
      if (!node.isTypeOnly && !declaration.isTypeOnly && !declaration.moduleSpecifier) {
        const symbol = checker.getExportSpecifierLocalTargetSymbol(node);
        if (symbol) (hasValue(node.name, checker) ? value : type).add(symbol);
      }
      return false;
    }
    // `export default SomeInterface` is erased, so it is not a value use.
    if (ts.isExportAssignment(node) && ts.isIdentifier(node.expression) && !hasValue(node.expression, checker)) return false;
    if (ts.isIdentifier(node) && imported.has(node.text)) {
      const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
        ? checker.getShorthandAssignmentValueSymbol(node.parent)
        : checker.getSymbolAtLocation(node);
      if (symbol && symbol === imported.get(node.text)) (isTypePosition(node) ? type : value).add(symbol);
    }
    return true;
  });
  return { value, type };
}

function hasValue(name: ts.Node, checker: ts.TypeChecker): boolean {
  let symbol = checker.getSymbolAtLocation(name);
  const seen = new Set<ts.Symbol>();
  while (symbol && symbol.flags & ts.SymbolFlags.Alias && !seen.has(symbol)) {
    seen.add(symbol);
    symbol = checker.getAliasedSymbol(symbol);
  }
  return !symbol?.declarations?.length || (symbol.flags & ts.SymbolFlags.Value) !== 0;
}

export function hasDecorators(root: ts.Node): boolean {
  let found = false;
  walkNodes(root, (node) => { found ||= ts.canHaveDecorators(node) && (ts.getDecorators(node)?.length ?? 0) > 0; });
  return found;
}

function insideFunction(node: ts.Node): boolean {
  for (let current = node.parent; current; current = current.parent) if (ts.isFunctionLike(current)) return true;
  return false;
}

function fileEdges(project: Project, file: string, source: ts.SourceFile): ImportEdge[] {
  const { checker } = project;
  const options = project.files.get(file)?.options ?? {};
  const forced = options.verbatimModuleSyntax === true || (options.emitDecoratorMetadata === true && hasDecorators(source));
  const usage = importUsage(source, checker, options);
  const edges: ImportEdge[] = [];
  const add = (node: ts.Node, literal: ts.StringLiteralLike, runtime: boolean, typeUsageOnly = false): void => {
    edges.push({ from: file, specifier: literal.text, to: project.resolve(literal.text, file), node, literal, runtime, typeUsageOnly });
  };
  walkNodes(source, (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
      const clause = node.importClause;
      if (!clause) add(node, node.moduleSpecifier, true);
      else if (clause.isTypeOnly) add(node, node.moduleSpecifier, false);
      else {
        const names = bindings(clause);
        const symbols = names.map((name) => checker.getSymbolAtLocation(name));
        const valueUsed = symbols.some((symbol) => symbol !== undefined && usage.value.has(symbol));
        const typeUsed = symbols.some((symbol) => symbol !== undefined && usage.type.has(symbol));
        add(node, node.moduleSpecifier, forced || valueUsed, typeUsed && !valueUsed);
      }
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      const clause = node.exportClause;
      const runtime = !node.isTypeOnly && (!clause || ts.isNamespaceExport(clause) || forced
        || clause.elements.some((element) => !element.isTypeOnly && hasValue(element.name, checker)));
      add(node, node.moduleSpecifier, runtime);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && ts.isStringLiteralLike(node.moduleReference.expression)) {
      add(node, node.moduleReference.expression, !node.isTypeOnly);
    } else if (ts.isCallExpression(node) && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) add(node, node.arguments[0], false);
      else if (ts.isIdentifier(node.expression) && node.expression.text === "require") add(node, node.arguments[0], !insideFunction(node));
    }
  });
  return edges;
}

export function collectImports(project: Project): Map<string, ImportEdge[]> {
  const result = new Map<string, ImportEdge[]>();
  for (const file of project.files.keys()) {
    const source = project.program.getSourceFile(file);
    result.set(file, source ? fileEdges(project, file, source) : []);
  }
  return result;
}

/** Strongly connected components of the runtime import graph, each with one concrete cycle. */
export function findCycles(imports: Map<string, ImportEdge[]>): Array<{ members: string[]; path: string[] }> {
  const next = (file: string): string[] => [...new Set((imports.get(file) ?? []).filter((edge) => edge.runtime && edge.to).map((edge) => edge.to as string))].sort();
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const open = new Set<string>();
  const components: string[][] = [];
  for (const start of [...imports.keys()].sort()) {
    if (index.has(start)) continue;
    const work: Array<{ file: string; children: string[]; at: number }> = [];
    const push = (file: string): void => {
      index.set(file, index.size);
      low.set(file, index.get(file) as number);
      stack.push(file);
      open.add(file);
      work.push({ file, children: next(file), at: 0 });
    };
    push(start);
    while (work.length > 0) {
      const frame = work[work.length - 1] as { file: string; children: string[]; at: number };
      const child = frame.children[frame.at++];
      if (child !== undefined) {
        if (!index.has(child)) push(child);
        else if (open.has(child)) low.set(frame.file, Math.min(low.get(frame.file) as number, index.get(child) as number));
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent) low.set(parent.file, Math.min(low.get(parent.file) as number, low.get(frame.file) as number));
      if (low.get(frame.file) === index.get(frame.file)) {
        const members = stack.splice(stack.indexOf(frame.file));
        for (const member of members) open.delete(member);
        if (members.length > 1 || frame.children.includes(frame.file)) components.push(members.sort());
      }
    }
  }
  return components.map((members) => {
    const first = members[0] as string;
    const inside = new Set(members);
    const queue: string[][] = [[first]];
    const seen = new Set<string>();
    while (queue.length > 0) {
      const route = queue.shift() as string[];
      for (const child of next(route[route.length - 1] as string)) {
        if (child === first) return { members, path: [...route, first] };
        if (inside.has(child) && !seen.has(child)) {
          seen.add(child);
          queue.push([...route, child]);
        }
      }
    }
    return { members, path: [first] };
  });
}
