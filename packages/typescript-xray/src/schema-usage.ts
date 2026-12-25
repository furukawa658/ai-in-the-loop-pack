import ts from "typescript";
import type { ImpactSpan, Unresolved } from "@ai-in-the-loop/xray-core";
import { declarations } from "./map.js";
import type { Project } from "./project.js";

export type UsageKind = "parse" | "infer" | "type" | "derive" | "import" | "export" | "wrapper" | "container" | "field" | "reference";

export interface SchemaUsage {
  schemaId: string;
  symbolId: string;
  kind: UsageKind;
  directness: "direct" | "indirect";
  span: ImpactSpan;
  text: string;
}

export interface SchemaTrace {
  usages: SchemaUsage[];
  unresolved: Unresolved[];
  files: string[];
}

type Role = "schema" | "type" | "value" | "factory";
interface Item { name: ts.Node; role: Role; direct: boolean; path: string[] }

const PARSERS = new Set(["parse", "safeParse", "parseAsync", "safeParseAsync", "spa"]);
const DERIVERS = new Set(["extend", "safeExtend", "merge", "pick", "omit", "partial", "required", "array", "optional", "nullable", "nullish", "strict", "passthrough", "transform", "pipe", "and", "or", "refine", "superRefine", "default", "describe", "meta", "brand"]);

// The same declarations are searched once per traced field.
const referenceCache = new WeakMap<Project, Map<string, readonly ts.ReferencedSymbol[]>>();

function referencesAt(project: Project, file: string, position: number): readonly ts.ReferencedSymbol[] {
  let cache = referenceCache.get(project);
  if (!cache) referenceCache.set(project, cache = new Map());
  const key = `${file}:${position}`;
  let result = cache.get(key);
  if (!result) cache.set(key, result = project.service.findReferences(file, position) ?? []);
  return result;
}

function nodeAt(source: ts.SourceFile, position: number): ts.Node {
  let current: ts.Node = source;
  for (;;) {
    const child: ts.Node | undefined = ts.forEachChild(current, (item) => item.getStart(source) <= position && position < item.getEnd() ? item : undefined);
    if (!child) return current;
    current = child;
  }
}

function findUp<T extends ts.Node>(node: ts.Node, test: (value: ts.Node) => value is T): T | undefined {
  for (let current: ts.Node | undefined = node; current && !ts.isSourceFile(current); current = current.parent) {
    if (test(current)) return current;
  }
  return undefined;
}

// Skips wrappers that do not change which value flows onward.
function unwrap(node: ts.Expression): ts.Node {
  let current: ts.Node = node;
  while (current.parent && (ts.isAwaitExpression(current.parent) || ts.isParenthesizedExpression(current.parent) || ts.isNonNullExpression(current.parent))) current = current.parent;
  return current;
}

// Positions that only test or discard a value.
function isInert(value: ts.Node): boolean {
  const parent = value.parent;
  if (ts.isExpressionStatement(parent) || ts.isTypeOfExpression(parent)) return true;
  if (ts.isPrefixUnaryExpression(parent)) return parent.operator === ts.SyntaxKind.ExclamationToken;
  if (ts.isIfStatement(parent) || ts.isWhileStatement(parent)) return parent.expression === value;
  if (ts.isConditionalExpression(parent)) return parent.condition === value;
  if (!ts.isBinaryExpression(parent)) return false;
  const operator = parent.operatorToken.kind;
  if (operator === ts.SyntaxKind.AmpersandAmpersandToken) return parent.left === value;
  if (operator === ts.SyntaxKind.EqualsToken) return parent.left === value;
  return [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.InstanceOfKeyword].includes(operator);
}

export function traceSchemaUsage(project: Project, schema: { id: string; file: string; name: string }, field?: string): SchemaTrace {
  const usages: SchemaUsage[] = [];
  const unresolved: Unresolved[] = [];
  const files = new Set<string>();
  const entry = [...project.files.values()].find((item) => item.relative === schema.file);
  const source = entry ? project.program.getSourceFile(entry.file) : undefined;
  const declaration = source ? declarations(source).find((item) => item.name === schema.name)?.node : undefined;
  const root = declaration ? ts.getNameOfDeclaration(declaration) : undefined;
  if (!root) return { usages, files: [], unresolved: [{ reason: `${schema.id}: declaration was not found in the TypeScript project` }] };

  const zodNames = new Map<string, Set<string>>();
  const isZodCallee = (node: ts.Expression): boolean => {
    let current: ts.Expression = node;
    while (ts.isPropertyAccessExpression(current) || ts.isCallExpression(current)) current = current.expression;
    if (!ts.isIdentifier(current)) return false;
    const file = current.getSourceFile();
    let names = zodNames.get(file.fileName);
    if (!names) {
      names = new Set();
        for (const statement of file.statements) {
          if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
          const fromZod = /^zod(?:\/.*)?$/.test(statement.moduleSpecifier.text);
          const clause = statement.importClause;
          if (fromZod && clause?.name) names.add(clause.name.text);
          const bindings = clause?.namedBindings;
          if (fromZod && bindings && ts.isNamespaceImport(bindings)) names.add(bindings.name.text);
          if (bindings && ts.isNamedImports(bindings)) bindings.elements.forEach((element) => { if (fromZod || (element.propertyName ?? element.name).text === "z") names!.add(element.name.text); });
        }
      zodNames.set(file.fileName, names);
    }
    return names.has(current.text);
  };

  const seenItems = new Set<string>();
  const seenRefs = new Set<string>();
  const queue: Item[] = [];
  // Declarations whose values are followed, and hand-offs that are safe only if the receiver is one of them.
  const tracked = new Set<string>();
  const handOffs: Array<{ key: string; node: ts.Node; reason: string }> = [];
  const declarationKey = (name: ts.Node, path: string[]): string => `${name.getSourceFile().fileName}:${name.getStart()}:${path.join(".")}`;
  const enqueue = (name: ts.Node, role: Role, path: string[] = item.path): void => {
    if (role === "value") tracked.add(declarationKey(name, path));
    const key = `${role}:${declarationKey(name, path)}`;
    if (seenItems.has(key)) return;
    seenItems.add(key);
    queue.push({ name, role, direct: false, path });
  };

  const span = (node: ts.Node): ImpactSpan => {
    const file = node.getSourceFile();
    const start = file.getLineAndCharacterOfPosition(node.getStart(file));
    const end = file.getLineAndCharacterOfPosition(node.getEnd());
    return { file: project.files.get(file.fileName)?.relative ?? file.fileName, line: start.line + 1, column: start.character + 1, endLine: end.line + 1, endColumn: end.character + 1 };
  };
  const lineText = (node: ts.Node): string => {
    const file = node.getSourceFile();
    const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
    return (file.text.split("\n")[line] ?? "").trim().slice(0, 160);
  };

  const segments = field?.split(".") ?? [];
  let item: Item = { name: root, role: "schema", direct: true, path: segments };
  seenItems.add(`schema:${root.getSourceFile().fileName}:${root.getStart()}`);
  const symbolId = (): string => `${span(item.name).file}#${item.name.getText()}:${span(item.name).line}`;
  const record = (node: ts.Node, kind: UsageKind): void => {
    const location = span(node);
    files.add(location.file);
    const usage: SchemaUsage = { schemaId: schema.id, symbolId: symbolId(), kind, directness: item.direct ? "direct" : "indirect", span: location, text: lineText(node) };
    if (!usages.some((other) => other.kind === kind && other.span.file === location.file && other.span.line === location.line && other.symbolId === usage.symbolId)) usages.push(usage);
  };
  const giveUp = (node: ts.Node, reason: string): void => {
    files.add(span(node).file);
    unresolved.push({ reason: `${reason}: ${lineText(node)}`, span: span(node) });
  };

  const followBinding = (pattern: ts.ObjectBindingPattern, path: string[] = item.path): void => {
    const receive = (name: ts.BindingName, rest: string[]): void => {
      if (ts.isIdentifier(name)) enqueue(name, "value", rest);
      else if (ts.isObjectBindingPattern(name)) followBinding(name, rest);
      else giveUp(name, "array destructuring is not followed");
    };
    for (const element of pattern.elements) {
      const key = (element.propertyName ?? element.name).getText();
      if (element.dotDotDotToken) giveUp(element, "rest binding copies the remaining fields");
      else if (key === path[0]) {
        if (path.length === 1) record(element, "field");
        else receive(element.name, path.slice(1));
      } else if (key === "data") receive(element.name, path);
    }
  };

  const followReturned = (value: ts.Node, node: ts.Node, path: string[]): void => {
    const owner = findUp(value.parent, (item): item is ts.FunctionLikeDeclaration => ts.isFunctionDeclaration(item) || ts.isMethodDeclaration(item) || ts.isArrowFunction(item) || ts.isFunctionExpression(item));
    if (owner?.type) {
      if (/\b(?:any|unknown)\b/.test(owner.type.getText())) giveUp(node, "type is erased by the return annotation");
      return;
    }
    if (owner && (ts.isFunctionDeclaration(owner) || ts.isMethodDeclaration(owner)) && owner.name) enqueue(owner.name, "factory", path);
    else if (owner && ts.isVariableDeclaration(owner.parent) && ts.isIdentifier(owner.parent.name)) enqueue(owner.parent.name, "factory", path);
    else giveUp(node, "value returned from an anonymous function is not followed");
  };

  // Follows where a schema-typed value goes. `path` is what is still to be read from it.
  const followFlow = (expression: ts.Expression, node: ts.Node, path: string[] = item.path): void => {
    const value = unwrap(expression);
    const parent = value.parent;
    const member = (name: string, access: ts.Expression): boolean => {
      if (name === path[0]) {
        if (path.length === 1) record(access, "field");
        else followFlow(access, node, path.slice(1));
      } else if (name === "data") followFlow(access, node, path); // safeParse result
      else return false;
      return true;
    };
    if (ts.isVariableDeclaration(parent) && parent.initializer === value) {
      if (ts.isIdentifier(parent.name)) enqueue(parent.name, "value", path);
      else if (ts.isObjectBindingPattern(parent.name)) followBinding(parent.name, path);
      else giveUp(node, "array destructuring is not followed");
    } else if (ts.isElementAccessExpression(parent) && parent.expression === value) {
      const key = parent.argumentExpression;
      if (ts.isStringLiteralLike(key)) member(key.text, parent);
      else giveUp(node, ts.isNumericLiteral(key) ? "collection element use is not followed" : "dynamic property access");
    } else if (ts.isPropertyAccessExpression(parent) && parent.expression === value) {
      // Another field is unrelated; a method call may hand the value to a callback.
      if (!member(parent.name.text, parent) && ts.isCallExpression(parent.parent) && parent.parent.expression === parent) giveUp(node, "method call on the value is not followed");
    } else if (ts.isBindingElement(parent) && (parent.name === value || parent.propertyName === value)) {
      if (ts.isIdentifier(parent.name)) enqueue(parent.name, "value", path);
      else if (ts.isObjectBindingPattern(parent.name)) followBinding(parent.name, path);
      else giveUp(node, "array destructuring is not followed");
    } else if (ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent) || ts.isJsxSpreadAttribute(parent)) {
      giveUp(node, "spread copies the value; later field use is not followed");
    } else if (ts.isAsExpression(parent)) {
      if (parent.type.kind === ts.SyntaxKind.AnyKeyword || parent.type.kind === ts.SyntaxKind.UnknownKeyword) giveUp(node, "type is erased by a cast");
      else followFlow(parent, node, path);
    } else if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(value as ts.Expression)) {
      const index = parent.arguments.indexOf(value as ts.Expression);
      const signature = project.checker.getResolvedSignature(parent)?.declaration;
      const parameter = signature && "parameters" in signature ? signature.parameters[index] : undefined;
      const reason = "value passed to a parameter whose type is not followed";
      if (parameter && ts.isParameter(parameter) && parameter.type) handOffs.push({ key: declarationKey(parameter.name, path), node, reason });
      else giveUp(node, reason);
    } else if (ts.isReturnStatement(parent) || (ts.isArrowFunction(parent) && parent.body === value)) followReturned(value, node, path);
    else if (ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent) || ts.isArrayLiteralExpression(parent)) giveUp(node, "value stored in an object or array is not followed");
    else if (ts.isJsxExpression(parent) && ts.isJsxAttribute(parent.parent)) {
      // The receiving prop is read from the component's first parameter.
      const tag = parent.parent.parent.parent.tagName;
      let component = project.checker.getSymbolAtLocation(tag);
      if (component && component.flags & ts.SymbolFlags.Alias) component = project.checker.getAliasedSymbol(component);
      const owner = component?.valueDeclaration;
      const renderer = owner && ts.isVariableDeclaration(owner) ? owner.initializer : owner;
      const props = renderer && ts.isFunctionLike(renderer) ? renderer.parameters[0] : undefined;
      const declaration = props ? project.checker.getTypeAtLocation(props).getProperty(parent.parent.name.getText())?.declarations?.[0] : undefined;
      const name = declaration ? ts.getNameOfDeclaration(declaration) : undefined;
      const reason = "value passed to a component prop is not followed";
      if (name) handOffs.push({ key: declarationKey(name, path), node, reason });
      else giveUp(node, reason);
    } else if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.right === value) giveUp(node, "value is assigned to an existing target that is not followed");
    else if (!isInert(value)) giveUp(node, "value flows into an expression that is not followed");
  };

  const followAnnotation = (typeNode: ts.Node): void => {
    let current = typeNode;
    let collection = false;
    while (current.parent && ts.isTypeNode(current.parent) && !ts.isIndexedAccessTypeNode(current.parent) && !ts.isFunctionTypeNode(current.parent)) {
      current = current.parent;
      if (ts.isArrayTypeNode(current) || ts.isTupleTypeNode(current) || (ts.isTypeReferenceNode(current) && /^(?:Array|ReadonlyArray|Map|Set|Record)$/.test(current.typeName.getText()))) collection = true;
    }
    const owner = current.parent;
    if (collection) giveUp(owner, "collection type; field use on its elements is not followed");
    if (ts.isIndexedAccessTypeNode(owner)) {
      if (ts.isLiteralTypeNode(owner.indexType) && ts.isStringLiteral(owner.indexType.literal)) {
        if (owner.indexType.literal.text === item.path[0]) record(owner, "field");
      } else giveUp(owner, "indexed access with a non-literal key");
    } else if (ts.isTypeAliasDeclaration(owner) || ts.isInterfaceDeclaration(owner)) enqueue(owner.name, "type");
    else if (ts.isHeritageClause(owner)) {
      const declared = owner.parent;
      if ((ts.isInterfaceDeclaration(declared) || ts.isClassDeclaration(declared)) && declared.name) enqueue(declared.name, "type");
    } else if ((ts.isParameter(owner) || ts.isVariableDeclaration(owner) || ts.isPropertySignature(owner) || ts.isPropertyDeclaration(owner)) && owner.type === current) {
      tracked.add(declarationKey(owner.name, item.path));
      if (ts.isIdentifier(owner.name)) enqueue(owner.name, "value");
      else if (ts.isObjectBindingPattern(owner.name)) followBinding(owner.name);
    } else if ((ts.isFunctionDeclaration(owner) || ts.isMethodDeclaration(owner)) && owner.type === current && owner.name) enqueue(owner.name, "factory");
    else if ((ts.isArrowFunction(owner) || ts.isFunctionExpression(owner)) && owner.type === current && ts.isVariableDeclaration(owner.parent) && ts.isIdentifier(owner.parent.name)) enqueue(owner.parent.name, "factory");
    else if (ts.isAsExpression(owner) || ts.isSatisfiesExpression(owner)) followFlow(owner, owner);
    else if (ts.isCallExpression(owner) || ts.isNewExpression(owner)) giveUp(owner, "type argument of a call; values produced by it are not followed");
  };

  const followSchema = (node: ts.Identifier, expression: ts.Node): void => {
    const query = findUp(node, ts.isTypeQueryNode);
    if (query) {
      const reference = query.parent && ts.isTypeReferenceNode(query.parent) ? query.parent : undefined;
      if (reference && /(?:^|\.)(?:infer|input|output|TypeOf)$/.test(reference.typeName.getText())) {
        record(node, "infer");
        followAnnotation(reference);
      } else {
        record(node, "type");
        followAnnotation(query);
      }
      return;
    }
    const parent = expression.parent;
    const bind = (at: ts.Node): void => {
      record(node, "derive");
      const variable = findUp(at, ts.isVariableDeclaration);
      if (variable && ts.isIdentifier(variable.name)) enqueue(variable.name, "schema");
      else giveUp(at, "derived schema is not bound to a name");
    };
    // A chain such as S.pick(...).parse(x) yields data, not another schema.
    const derive = (at: ts.Node): void => {
      let current = at;
      while (ts.isPropertyAccessExpression(current.parent) && current.parent.expression === current
        && ts.isCallExpression(current.parent.parent) && current.parent.parent.expression === current.parent) {
        const method = current.parent.name.text;
        current = current.parent.parent;
        if (PARSERS.has(method)) {
          record(node, "parse");
          followFlow(current as ts.Expression, node);
          return;
        }
        if (method === "array") giveUp(node, "schema wrapped in a collection; field use on its elements is not followed");
      }
      bind(current);
    };
    const compose = (at: ts.Node): void => {
      giveUp(node, "schema nested inside another schema; field use through it is not followed");
      derive(at);
    };

    if (ts.isPropertyAccessExpression(parent) && parent.expression === expression) {
      const method = parent.name.text;
      const call = ts.isCallExpression(parent.parent) && parent.parent.expression === parent ? parent.parent : undefined;
      if (call && PARSERS.has(method)) {
        record(node, "parse");
        followFlow(call, node);
      } else if (PARSERS.has(method)) {
        record(node, "reference");
        giveUp(node, "parser passed as a value; its results are not followed");
      } else if (call && DERIVERS.has(method)) {
        if (method === "array") giveUp(node, "schema wrapped in a collection; field use on its elements is not followed");
        derive(call);
      } else if (method === "shape") {
        record(node, "reference");
        if (ts.isElementAccessExpression(parent.parent) && !ts.isStringLiteralLike(parent.parent.argumentExpression)) giveUp(node, "dynamic schema field lookup");
        else if (ts.isPropertyAccessExpression(parent.parent) && parent.parent.name.text === item.path[0]) record(parent.parent, "field");
      } else record(node, "reference");
    } else if (ts.isElementAccessExpression(parent) && parent.expression === expression) {
      record(node, "reference");
      giveUp(node, "dynamic schema member access");
    } else if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.includes(expression as ts.Expression)) {
      if (isZodCallee(parent.expression)) compose(parent);
      else {
        record(node, "wrapper");
        giveUp(node, "schema passed to a function; what it does with the schema is not followed");
      }
    } else if (ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent) || ts.isArrayLiteralExpression(parent)) {
      const call = findUp(parent, ts.isCallExpression);
      if (call && isZodCallee(call.expression)) compose(call);
      else {
        record(node, "container");
        giveUp(node, "schema stored in a container; dynamic lookups are not resolved");
      }
    } else if (ts.isVariableDeclaration(parent) && parent.initializer === expression) bind(parent);
    else {
      record(node, "reference");
      if (!isInert(expression)) giveUp(node, "schema flows into an expression that is not followed");
    }
  };

  for (let next: Item | undefined = item; next; next = queue.shift()) {
    item = next;
    const file = item.name.getSourceFile().fileName;
    for (const group of referencesAt(project, file, item.name.getStart())) {
      for (const reference of group.references) {
        const key = `${item.role}:${item.path.join(".")}:${reference.fileName}:${reference.textSpan.start}`;
        const current = project.program.getSourceFile(reference.fileName);
        if (seenRefs.has(key) || !current) continue;
        seenRefs.add(key);
        const node = nodeAt(current, reference.textSpan.start);
        if (!ts.isIdentifier(node)) continue;
        const parent = node.parent;
        if ((ts.isVariableDeclaration(parent) || ts.isTypeAliasDeclaration(parent) || ts.isInterfaceDeclaration(parent) || ts.isParameter(parent)
          || ts.isFunctionDeclaration(parent) || ts.isMethodDeclaration(parent) || ts.isPropertySignature(parent) || ts.isPropertyDeclaration(parent)) && parent.name === node) continue;
        if (ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent)) { record(node, "import"); continue; }
        if (ts.isExportSpecifier(parent) || ts.isExportAssignment(parent)) { record(node, "export"); continue; }
        // A JSX attribute or object key with the same symbol writes the property; it does not read it.
        if ((ts.isJsxAttribute(parent) || ts.isPropertyAssignment(parent)) && parent.name === node) continue;
        const expression: ts.Node = ts.isPropertyAccessExpression(parent) && parent.name === node ? parent : node;
        if (item.role === "schema") followSchema(node, expression);
        else if (item.role === "value") followFlow(expression as ts.Expression, node);
        else if (item.role === "factory") {
          const call = expression.parent;
          if (ts.isCallExpression(call) && call.expression === expression) {
            record(node, "reference");
            followFlow(call, node);
          }
        } else {
          const typeNode = findUp(node, (value): value is ts.TypeReferenceNode | ts.ExpressionWithTypeArguments => ts.isTypeReferenceNode(value) || ts.isExpressionWithTypeArguments(value));
          record(node, typeNode ? "type" : "reference");
          if (typeNode) followAnnotation(typeNode);
        }
      }
    }
  }

  for (const handOff of handOffs) {
    if (!tracked.has(handOff.key)) giveUp(handOff.node, handOff.reason);
  }

  usages.sort((left, right) => left.span.file === right.span.file ? left.span.line - right.span.line || left.span.column - right.span.column : left.span.file < right.span.file ? -1 : 1);
  const uniqueUnresolved = [...new Map(unresolved.map((value) => [`${value.span?.file}:${value.span?.line}:${value.reason}`, value])).values()];
  return { usages, unresolved: uniqueUnresolved, files: [...files].sort() };
}
