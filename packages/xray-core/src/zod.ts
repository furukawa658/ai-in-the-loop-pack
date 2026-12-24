import ts from "typescript";

export type ZodPrimitiveType =
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "datetime"
  | "uuid"
  | "enum"
  | "array"
  | "object"
  | "unknown";

export interface ZodFieldContract {
  name: string;
  type: ZodPrimitiveType;
  optional: boolean;
  nullable: boolean;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  enumValues?: string[];
  format?: string;
  exclusiveMinimum?: boolean;
  exclusiveMaximum?: boolean;
  refType?: string;
  elementType?: ZodPrimitiveType;
}

export interface ZodSchemaContract {
  name: string;
  fields: ZodFieldContract[];
  strict: boolean;
  dependencies: string[];
}

interface MutableZodSchemaContract {
  name: string;
  fields: Map<string, ZodFieldContract>;
  strict: boolean;
  dependencies: Set<string>;
}

function sourceFile(fileName: string, source: string): ts.SourceFile {
  return ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
}

function zodAliases(file: ts.SourceFile): Set<string> {
  const aliases = new Set<string>();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement)
      || !ts.isStringLiteral(statement.moduleSpecifier)
      || !statement.moduleSpecifier.text.startsWith("zod")) continue;
    const bindings = statement.importClause?.namedBindings;
    if (statement.importClause?.name) aliases.add(statement.importClause.name.text);
    if (bindings && ts.isNamespaceImport(bindings)) aliases.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        if ((element.propertyName?.text ?? element.name.text) === "z") aliases.add(element.name.text);
      }
    }
  }
  return aliases;
}

function aliasPattern(aliases: Set<string>): string {
  return [...aliases].map((alias) => alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
}

function declarations(file: ts.SourceFile): Map<string, ts.Expression> {
  const result = new Map<string, ts.Expression>();
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer) {
        result.set(declaration.name.text, declaration.initializer);
      }
    }
  }
  return result;
}

function numericMethod(node: ts.Node, method: string, file: ts.SourceFile): number | undefined {
  const match = node.getText(file).match(new RegExp(`\\.${method}\\s*\\(\\s*(-?\\d+(?:\\.\\d+)?)\\s*\\)`));
  return match?.[1] ? Number(match[1]) : undefined;
}

function primitiveType(text: string, aliases: Set<string>): ZodPrimitiveType {
  const prefix = `(?:${aliasPattern(aliases)})`;
  if (new RegExp(`\\b${prefix}\\.array\\s*\\(`).test(text)) return "array";
  if (new RegExp(`\\b${prefix}\\.date\\s*\\(|\\b${prefix}\\.iso\\.datetime\\s*\\(`).test(text) || /\.datetime\s*\(/.test(text)) return "datetime";
  if (new RegExp(`\\b${prefix}\\.uuid\\s*\\(`).test(text) || /\.uuid\s*\(/.test(text)) return "uuid";
  if (new RegExp(`\\b${prefix}\\.string\\s*\\(`).test(text)) return "string";
  if (new RegExp(`\\b${prefix}\\.(?:coerce\\.)?number\\s*\\(`).test(text)) return /\.int\s*\(/.test(text) ? "integer" : "number";
  if (new RegExp(`\\b${prefix}\\.boolean\\s*\\(`).test(text)) return "boolean";
  if (new RegExp(`\\b${prefix}\\.enum\\s*\\(`).test(text)) return "enum";
  if (new RegExp(`\\b${prefix}\\.object\\s*\\(`).test(text)) return "object";
  return "unknown";
}

function fieldModel(node: ts.Expression, name: string, file: ts.SourceFile, aliases: Set<string>): ZodFieldContract {
  const text = node.getText(file);
  const type = primitiveType(text, aliases);
  const enumPattern = new RegExp(`\\b(?:${aliasPattern(aliases)})\\.enum\\s*\\(\\s*\\[([^\\]]*)\\]`);
  const enumMatch = text.match(enumPattern);
  let arrayArgument: ts.Expression | undefined;
  const visit = (current: ts.Node): void => {
    if (arrayArgument) return;
    if (ts.isCallExpression(current)
      && ts.isPropertyAccessExpression(current.expression)
      && ts.isIdentifier(current.expression.expression)
      && aliases.has(current.expression.expression.text)
      && current.expression.name.text === "array") {
      arrayArgument = current.arguments[0];
      return;
    }
    ts.forEachChild(current, visit);
  };
  visit(node);
  const elementText = arrayArgument?.getText(file);
  const refMatch = elementText?.match(/^([A-Za-z_][A-Za-z0-9_]*Schema)\b/)
    ?? text.match(/^([A-Za-z_][A-Za-z0-9_]*Schema)\b/);
  const arrayType = elementText ? primitiveType(elementText, aliases) : undefined;
  const exactLength = numericMethod(node, "length", file);
  const minimum = /\.positive\s*\(/.test(text) ? 0 : /\.nonnegative\s*\(/.test(text) ? 0 : numericMethod(node, "min", file);
  const format = /\.email\s*\(/.test(text)
    ? "email"
    : /\.datetime\s*\(/.test(text)
      ? "date-time"
      : /\.uuid\s*\(/.test(text)
        ? "uuid"
        : undefined;

  return {
    name,
    type,
    optional: /\.optional\s*\(/.test(text) || /\.nullish\s*\(/.test(text) || /\.default\s*\(/.test(text),
    nullable: /\.nullable\s*\(/.test(text) || /\.nullish\s*\(/.test(text),
    minimum,
    maximum: numericMethod(node, "max", file),
    minLength: type === "string" ? (exactLength ?? numericMethod(node, "min", file)) : undefined,
    maxLength: type === "string" ? (exactLength ?? numericMethod(node, "max", file)) : undefined,
    minItems: type === "array" ? numericMethod(node, "min", file) : undefined,
    maxItems: type === "array" ? numericMethod(node, "max", file) : undefined,
    enumValues: enumMatch?.[1]
      ? [...enumMatch[1].matchAll(/["']([^"']+)["']/g)].flatMap((match) => match[1] ? [match[1]] : [])
      : undefined,
    format,
    exclusiveMinimum: /\.positive\s*\(/.test(text) || undefined,
    refType: refMatch?.[1],
    elementType: arrayType
  };
}

function propertyEntries(argument: ts.Expression | undefined, file: ts.SourceFile, aliases: Set<string>): Array<[string, ZodFieldContract]> {
  if (!argument || !ts.isObjectLiteralExpression(argument)) return [];
  return argument.properties.filter(ts.isPropertyAssignment).map((property) => {
    const name = ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)
      ? property.name.text
      : property.name.getText(file);
    return [name, fieldModel(property.initializer, name, file, aliases)];
  });
}

function modelExpression(
  name: string,
  expression: ts.Expression,
  declarationMap: Map<string, ts.Expression>,
  file: ts.SourceFile,
  aliases: Set<string>,
  visiting = new Set<string>()
): MutableZodSchemaContract | undefined {
  if (visiting.has(name)) return undefined;
  visiting.add(name);
  let result: MutableZodSchemaContract = { name, fields: new Map(), strict: false, dependencies: new Set() };
  let cursor = expression;
  const operations: Array<{ kind: string; argument?: ts.Expression }> = [];

  while (ts.isCallExpression(cursor) && ts.isPropertyAccessExpression(cursor.expression)) {
    const kind = cursor.expression.name.text;
    if (kind === "object") break;
    operations.push({ kind, argument: cursor.arguments[0] });
    cursor = cursor.expression.expression;
  }

  if (ts.isCallExpression(cursor)
    && ts.isPropertyAccessExpression(cursor.expression)
    && cursor.expression.name.text === "object") {
    for (const [key, value] of propertyEntries(cursor.arguments[0], file, aliases)) result.fields.set(key, value);
  } else if (ts.isIdentifier(cursor)) {
    const dependency = cursor.text;
    result.dependencies.add(dependency);
    const source = declarationMap.get(dependency);
    const inherited = source
      ? modelExpression(dependency, source, declarationMap, file, aliases, new Set(visiting))
      : undefined;
    if (inherited) {
      result = {
        name,
        fields: new Map(inherited.fields),
        strict: inherited.strict,
        dependencies: new Set([...inherited.dependencies, dependency])
      };
    }
  }

  for (const operation of operations.reverse()) {
    if (operation.kind === "extend") {
      for (const [key, value] of propertyEntries(operation.argument, file, aliases)) result.fields.set(key, value);
    } else if (operation.kind === "merge" && operation.argument) {
      const merged = ts.isIdentifier(operation.argument)
        ? modelExpression(operation.argument.text, declarationMap.get(operation.argument.text) ?? operation.argument, declarationMap, file, aliases, new Set(visiting))
        : modelExpression(name, operation.argument, declarationMap, file, aliases, new Set(visiting));
      if (merged) {
        for (const [key, value] of merged.fields) result.fields.set(key, value);
        result.dependencies = new Set([...result.dependencies, ...merged.dependencies]);
      }
    } else if (operation.kind === "pick" && operation.argument && ts.isObjectLiteralExpression(operation.argument)) {
      const keys = new Set(operation.argument.properties.filter(ts.isPropertyAssignment).map((property) => property.name.getText(file).replace(/["']/g, "")));
      for (const key of [...result.fields.keys()]) if (!keys.has(key)) result.fields.delete(key);
    } else if (operation.kind === "omit" && operation.argument && ts.isObjectLiteralExpression(operation.argument)) {
      for (const property of operation.argument.properties.filter(ts.isPropertyAssignment)) {
        result.fields.delete(property.name.getText(file).replace(/["']/g, ""));
      }
    } else if (operation.kind === "partial") {
      for (const field of result.fields.values()) field.optional = true;
    } else if (operation.kind === "required") {
      for (const field of result.fields.values()) field.optional = false;
    } else if (operation.kind === "strict") {
      result.strict = true;
    }
  }

  visiting.delete(name);
  return result;
}

export function parseZodSchemaContracts(fileName: string, source: string): ZodSchemaContract[] {
  const file = sourceFile(fileName, source);
  const declarationMap = declarations(file);
  const aliases = zodAliases(file);
  if (aliases.size === 0) return [];

  const contracts: ZodSchemaContract[] = [];
  for (const [name, expression] of declarationMap) {
    const model = modelExpression(name, expression, declarationMap, file, aliases, new Set());
    if (!model || model.fields.size === 0) continue;
    contracts.push({
      name,
      fields: [...model.fields.values()],
      strict: model.strict,
      dependencies: [...model.dependencies]
    });
  }
  return contracts;
}
