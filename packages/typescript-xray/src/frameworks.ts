import ts from "typescript";
import { walkNodes } from "./graph.js";

export interface FrameworkFinding {
  code: "TS-101" | "TS-102" | "TS-201";
  node: ts.Node;
  key: string;
  message: string;
  hint: string;
  evidence: Record<string, string | boolean>;
  edit?: { start: number; end: number; replacement: string };
}

const EFFECTS = new Set(["useEffect", "useLayoutEffect", "useInsertionEffect"]);
const ARRAY_MUTATORS = new Set(["push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill", "copyWithin"]);
const COLLECTION_MUTATORS = new Set(["set", "add", "delete", "clear"]);
const COMPLETING = new Set(["take", "first", "takeUntil", "takeUntilDestroyed", "takeWhile"]);

function importOf(checker: ts.TypeChecker, node: ts.Node): { module: string; name: string } | undefined {
  if (!ts.isIdentifier(node)) return undefined;
  const declaration = checker.getSymbolAtLocation(node)?.declarations?.[0];
  if (!declaration) return undefined;
  const from = (statement: ts.Node): string => ts.isImportDeclaration(statement) && ts.isStringLiteralLike(statement.moduleSpecifier) ? statement.moduleSpecifier.text : "";
  if (ts.isImportSpecifier(declaration)) return { module: from(declaration.parent.parent.parent), name: (declaration.propertyName ?? declaration.name).text };
  if (ts.isNamespaceImport(declaration)) return { module: from(declaration.parent.parent), name: "*" };
  if (ts.isImportClause(declaration)) return { module: from(declaration.parent), name: "default" };
  return undefined;
}

function reactHook(checker: ts.TypeChecker, callee: ts.Expression): string | undefined {
  if (ts.isPropertyAccessExpression(callee)) {
    const imported = importOf(checker, callee.expression);
    return imported?.module === "react" && (imported.name === "*" || imported.name === "default") ? callee.name.text : undefined;
  }
  const imported = importOf(checker, callee);
  return imported?.module === "react" ? imported.name : undefined;
}

/** With noLib, browser globals have no symbol unless the project declares a binding of the same name. */
function isGlobal(checker: ts.TypeChecker, node: ts.Node, ...names: string[]): boolean {
  return ts.isIdentifier(node) && names.includes(node.text) && !checker.getSymbolAtLocation(node)?.declarations?.length;
}

function timerCall(checker: ts.TypeChecker, call: ts.CallExpression): "" | "window." | undefined {
  if (isGlobal(checker, call.expression, "setInterval")) return "";
  const callee = call.expression;
  return ts.isPropertyAccessExpression(callee) && callee.name.text === "setInterval" && isGlobal(checker, callee.expression, "window") ? "window." : undefined;
}

function isListenerCall(call: ts.CallExpression): boolean {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "addEventListener") return false;
  const options = call.arguments[2];
  return !(options && ts.isObjectLiteralExpression(options) && options.properties.some((property) => {
    const name = property.name?.getText();
    return name === "signal" || (name === "once" && ts.isPropertyAssignment(property) && property.initializer.kind === ts.SyntaxKind.TrueKeyword);
  }));
}

/** Visits the nodes under `root` without entering nested functions. */
function ownNodes(root: ts.Node, visit: (node: ts.Node) => void): void {
  walkNodes(root, (node) => {
    if (node === root) return true;
    if (ts.isFunctionLike(node)) return false;
    visit(node);
    return true;
  });
}

/**
 * A handler is safe to remove only when each component instance creates its own;
 * removing a module-level handler would also detach the registration of other instances.
 */
function ownedHandler(checker: ts.TypeChecker, body: ts.Block, node: ts.Expression): boolean {
  if (!ts.isIdentifier(node)) return false;
  const declaration = checker.getSymbolAtLocation(node)?.declarations?.[0];
  if (!declaration) return false;
  let component: ts.Node | undefined = body.parent.parent;
  while (component && !ts.isFunctionLike(component)) component = component.parent;
  if (!component || declaration.getSourceFile() !== body.getSourceFile()
    || declaration.pos < component.pos || declaration.end > component.end) return false;
  if (ts.isFunctionDeclaration(declaration)) return true;
  if (!ts.isVariableDeclaration(declaration) || !(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const)) return false;
  const value = declaration.initializer;
  if (!value) return false;
  if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return true;
  // `useCallback(shared)` hands back a function that other instances may also register.
  const callback = ts.isCallExpression(value) && reactHook(checker, value.expression) === "useCallback" ? value.arguments[0] : undefined;
  return callback !== undefined && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback));
}

function literalOptions(node: ts.Expression | undefined): boolean {
  const literal = (value: ts.Expression): boolean => value.kind === ts.SyntaxKind.TrueKeyword || value.kind === ts.SyntaxKind.FalseKeyword;
  if (!node || literal(node)) return true;
  return ts.isObjectLiteralExpression(node) && node.properties.every((property) => ts.isPropertyAssignment(property) && literal(property.initializer));
}

function releaseFor(checker: ts.TypeChecker, body: ts.Block, call: ts.CallExpression): string | undefined {
  const source = body.getSourceFile();
  const parent = call.parent;
  const prefix = timerCall(checker, call);
  if (prefix !== undefined) {
    if (!ts.isVariableDeclaration(parent) || !ts.isIdentifier(parent.name)) return undefined;
    const list = parent.parent;
    if (!ts.isVariableDeclarationList(list) || !(list.flags & ts.NodeFlags.Const) || list.parent.parent !== body) return undefined;
    return `${prefix}clearInterval(${parent.name.text});`;
  }
  const callee = call.expression as ts.PropertyAccessExpression;
  const [event, listener, options] = call.arguments;
  if (!ts.isExpressionStatement(parent) || parent.parent !== body) return undefined;
  if (!isGlobal(checker, callee.expression, "window", "document") || !event || !ts.isStringLiteralLike(event)) return undefined;
  if (!listener || call.arguments.length > 3 || !ownedHandler(checker, body, listener) || !literalOptions(options)) return undefined;
  const args = call.arguments.map((argument) => argument.getText(source)).join(", ");
  return `${callee.expression.getText(source)}.removeEventListener(${args});`;
}

function cleanupEdit(checker: ts.TypeChecker, body: ts.Block, acquisitions: ts.CallExpression[]): FrameworkFinding["edit"] {
  let exits = false;
  ownNodes(body, (node) => { exits ||= ts.isReturnStatement(node) || ts.isThrowStatement(node); });
  if (exits) return undefined;
  const releases = acquisitions.map((call) => releaseFor(checker, body, call));
  if (releases.some((release) => release === undefined)) return undefined;
  const source = body.getSourceFile();
  const text = source.text;
  const brace = body.getEnd() - 1;
  const lineStart = text.lastIndexOf("\n", brace - 1) + 1;
  if (/^[ \t]*$/.test(text.slice(lineStart, brace))) {
    const first = body.statements[0];
    if (!first) return undefined;
    const indent = /^[ \t]*/.exec(text.slice(text.lastIndexOf("\n", first.getStart(source) - 1) + 1))?.[0] ?? "";
    const unit = indent.startsWith("\t") ? "\t" : "  ";
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    const lines = ["return () => {", ...releases.map((release) => `${unit}${release}`), "};"];
    return { start: lineStart, end: lineStart, replacement: lines.map((line) => `${indent}${line}${eol}`).join("") };
  }
  const separator = /;\s*$/.test(text.slice(0, brace)) ? "" : ";";
  return { start: brace, end: brace, replacement: `${separator} return () => { ${releases.join(" ")} }; ` };
}

function effectFinding(checker: ts.TypeChecker, call: ts.CallExpression, owner: string): FrameworkFinding | undefined {
  const effect = call.arguments[0];
  if (!effect || !(ts.isArrowFunction(effect) || ts.isFunctionExpression(effect))) return undefined;
  const acquisitions: ts.CallExpression[] = [];
  let cleanup = false;
  const inspect = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && (timerCall(checker, node) !== undefined || isListenerCall(node))) acquisitions.push(node);
    if (ts.isReturnStatement(node) && node.expression) cleanup = true;
  };
  // Changing the return value of an async, generator, or explicitly typed effect breaks it.
  const repairable = !effect.type && !effect.asteriskToken && !(ts.getCombinedModifierFlags(effect) & ts.ModifierFlags.Async);
  if (ts.isBlock(effect.body)) ownNodes(effect.body, inspect);
  else {
    inspect(effect.body);
    ownNodes(effect.body, inspect);
    cleanup = ts.isArrowFunction(effect.body);
  }
  if (cleanup || acquisitions.length === 0) return undefined;
  const acquired = acquisitions.map((item) => item.getText().replace(/\s+/g, " ").slice(0, 80));
  return {
    code: "TS-101",
    node: call,
    key: `${owner}:${acquired.join("|")}`,
    message: `${owner}: the effect acquires ${acquired.length} listener or timer and returns no cleanup.`,
    hint: "Return a cleanup function that removes the listener or clears the timer.",
    evidence: { acquisitions: acquired.join("; ") },
    edit: repairable && ts.isBlock(effect.body) ? cleanupEdit(checker, effect.body, acquisitions) : undefined
  };
}

function unwrapExpression(node: ts.Expression): ts.Expression {
  let current = node;
  while (ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isTypeAssertionExpression(current)
    || ts.isParenthesizedExpression(current) || ts.isNonNullExpression(current)) {
    current = current.expression;
  }
  return current;
}

function stateKind(checker: ts.TypeChecker, call: ts.CallExpression, hook: string): "array" | "object" | "collection" | undefined {
  const initializer = call.arguments[2];
  if (hook === "useReducer" && initializer) {
    const value = unwrapExpression(initializer);
    const symbol = ts.isIdentifier(value) && value.text === "undefined" ? checker.getSymbolAtLocation(value) : undefined;
    const globalUndefined = ts.isIdentifier(value) && value.text === "undefined" && (!symbol || !symbol.declarations?.length);
    if (!globalUndefined && !ts.isVoidExpression(value)) return undefined;
  }
  const argument = call.arguments[hook === "useReducer" ? 1 : 0];
  const initial = argument ? unwrapExpression(argument) : undefined;
  const type = hook === "useState" ? call.typeArguments?.[0] : undefined;
  if (initial && ts.isNewExpression(initial) && ts.isIdentifier(initial.expression) && ["Map", "Set"].includes(initial.expression.text)) return "collection";
  if ((initial && ts.isArrayLiteralExpression(initial)) || (type && ts.isArrayTypeNode(type))) return "array";
  return initial && ts.isObjectLiteralExpression(initial) ? "object" : undefined;
}

function rootOf(node: ts.Expression): { root: ts.Expression; depth: number } {
  let current = node;
  let depth = 0;
  while (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current) || ts.isNonNullExpression(current) || ts.isParenthesizedExpression(current)) {
    if (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) depth += 1;
    current = current.expression;
  }
  return { root: current, depth };
}

function mutations(checker: ts.TypeChecker, source: ts.SourceFile, states: Map<ts.Symbol, string>): FrameworkFinding[] {
  const findings: FrameworkFinding[] = [];
  const check = (node: ts.Node, target: ts.Expression, method?: string): void => {
    const { root, depth } = rootOf(target);
    if (!ts.isIdentifier(root)) return;
    const symbol = checker.getSymbolAtLocation(root);
    const kind = symbol ? states.get(symbol) : undefined;
    if (!kind) return;
    if (method === undefined) {
      if (depth === 0) return;
    } else if (!((kind === "array" && ARRAY_MUTATORS.has(method)) || (kind === "object" && depth > 0 && ARRAY_MUTATORS.has(method))
      || (kind === "collection" && depth === 0 && COLLECTION_MUTATORS.has(method)))) return;
    const text = node.getText(source).replace(/\s+/g, " ").slice(0, 80);
    findings.push({
      code: "TS-102",
      node,
      key: `${root.text}:${text}`,
      message: `React state "${root.text}" is mutated in place; React will not observe the change.`,
      hint: "Create a new value and pass it to the state setter.",
      evidence: { state: root.text, expression: text }
    });
  };
  walkNodes(source, (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) check(node, node.expression.expression, node.expression.name.text);
    else if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) check(node, node.left);
    else if (ts.isDeleteExpression(node)) check(node, node.expression);
    else if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
      && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) check(node, node.operand);
  });
  return findings;
}

function endlessSource(checker: ts.TypeChecker, call: ts.CallExpression): string | undefined {
  const imported = importOf(checker, call.expression);
  if (imported?.module !== "rxjs") return undefined;
  if (imported.name === "interval" || (imported.name === "timer" && call.arguments.length >= 2)) return imported.name;
  const target = call.arguments[0];
  return imported.name === "fromEvent" && target && isGlobal(checker, target, "window", "document") ? imported.name : undefined;
}

function angularFindings(checker: ts.TypeChecker, node: ts.ClassDeclaration): FrameworkFinding[] {
  const component = (ts.getDecorators(node) ?? []).some((decorator) => {
    if (!ts.isCallExpression(decorator.expression)) return false;
    const imported = importOf(checker, decorator.expression.expression);
    return imported?.module === "@angular/core" && (imported.name === "Component" || imported.name === "Directive");
  });
  if (!component) return [];
  const name = node.name?.text ?? "anonymous";
  const calls: ts.CallExpression[] = [];
  walkNodes(node, (child) => { if (ts.isCallExpression(child)) calls.push(child); });
  const invokes = (method: string): boolean => calls.some((call) =>
    (ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === method) || isGlobal(checker, call.expression, method));
  const findings: FrameworkFinding[] = [];
  const report = (call: ts.CallExpression, source: string, hint: string): void => {
    findings.push({
      code: "TS-201",
      node: call,
      key: `${name}:${source}:${call.getText().replace(/\s+/g, " ").slice(0, 80)}`,
      message: `${name}: ${source} never completes and the class shows no teardown for it.`,
      hint,
      evidence: { component: name, source }
    });
  };
  for (const call of calls) {
    if (timerCall(checker, call) !== undefined) {
      if (!invokes("clearInterval")) report(call, "setInterval", "Call clearInterval in ngOnDestroy or DestroyRef.onDestroy.");
      continue;
    }
    if (!ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== "subscribe") continue;
    let receiver = call.expression.expression;
    let completes = false;
    while (ts.isCallExpression(receiver) && ts.isPropertyAccessExpression(receiver.expression) && receiver.expression.name.text === "pipe") {
      completes ||= receiver.arguments.some((argument) => ts.isCallExpression(argument)
        && ts.isIdentifier(argument.expression) && COMPLETING.has(argument.expression.text));
      receiver = receiver.expression.expression;
    }
    const source = ts.isCallExpression(receiver) ? endlessSource(checker, receiver) : undefined;
    if (!source || completes) continue;
    const parent = call.parent;
    const kept = ts.isBinaryExpression(parent) || ts.isPropertyDeclaration(parent) || ts.isVariableDeclaration(parent)
      || ts.isArrayLiteralExpression(parent)
      || (ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression) && ["add", "push"].includes(parent.expression.name.text));
    if (!(kept && invokes("unsubscribe"))) report(call, source, "Add takeUntilDestroyed() to the pipe or unsubscribe on destroy.");
  }
  return findings;
}

function ownerName(node: ts.Node): string {
  for (let current: ts.Node | undefined = node.parent; current; current = current.parent) {
    if (ts.isFunctionDeclaration(current) && current.name) return current.name.text;
    if (ts.isVariableDeclaration(current) && ts.isIdentifier(current.name)) return current.name.text;
  }
  return "module";
}

export function frameworkFindings(checker: ts.TypeChecker, source: ts.SourceFile): FrameworkFinding[] {
  const findings: FrameworkFinding[] = [];
  const states = new Map<ts.Symbol, string>();
  walkNodes(source, (node) => {
    if (ts.isCallExpression(node)) {
      const hook = reactHook(checker, node.expression);
      if (hook && EFFECTS.has(hook)) {
        const finding = effectFinding(checker, node, ownerName(node));
        if (finding) findings.push(finding);
      }
      if ((hook === "useState" || hook === "useReducer") && ts.isVariableDeclaration(node.parent) && ts.isArrayBindingPattern(node.parent.name)) {
        const element = node.parent.name.elements[0];
        const kind = stateKind(checker, node, hook);
        if (kind && element && ts.isBindingElement(element) && ts.isIdentifier(element.name)) {
          const symbol = checker.getSymbolAtLocation(element.name);
          if (symbol) states.set(symbol, kind);
        }
      }
    }
    if (ts.isClassDeclaration(node)) findings.push(...angularFindings(checker, node));
  });
  if (states.size > 0) findings.push(...mutations(checker, source, states));
  return findings;
}
