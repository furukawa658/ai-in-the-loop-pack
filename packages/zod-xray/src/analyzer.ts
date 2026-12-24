import ts from "typescript";

export type ZodDiagnosticSeverity = "error" | "warning" | "information";

export interface ZodTextEdit {
  start: number;
  end: number;
  newText: string;
  title: string;
}

export interface ZodDiagnostic {
  code: `ZOD-${string}`;
  severity: ZodDiagnosticSeverity;
  message: string;
  start: number;
  end: number;
  line: number;
  column: number;
  fixes: ZodTextEdit[];
}

function isZodImport(node: ts.ImportDeclaration): boolean {
  return ts.isStringLiteral(node.moduleSpecifier) && ["zod", "zod/v4", "zod/v4/classic"].includes(node.moduleSpecifier.text);
}

function importedZodNames(sourceFile: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !isZodImport(statement) || !statement.importClause) continue;
    const bindings = statement.importClause.namedBindings;
    if (statement.importClause.name) names.add(statement.importClause.name.text);
    if (!bindings) continue;
    if (ts.isNamespaceImport(bindings)) names.add(bindings.name.text);
    if (ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        if (element.propertyName?.text === "z" || element.name.text === "z") names.add(element.name.text);
      }
    }
  }
  return names;
}

function propertyText(node: ts.Node, sourceFile: ts.SourceFile): string {
  return node.getText(sourceFile).replace(/\s+/g, " ");
}

function propertyName(node: ts.PropertyName, sourceFile: ts.SourceFile): string {
  if (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNumericLiteral(node)) return node.text;
  return node.getText(sourceFile);
}

function isZodMember(node: ts.Node, aliases: Set<string>, member?: string): node is ts.PropertyAccessExpression {
  return ts.isPropertyAccessExpression(node)
    && ts.isIdentifier(node.expression)
    && aliases.has(node.expression.text)
    && (member === undefined || node.name.text === member);
}

function isCallOf(node: ts.Node, aliases: Set<string>, member: string): node is ts.CallExpression {
  return ts.isCallExpression(node) && isZodMember(node.expression, aliases, member);
}

function findChainValues(node: ts.Node, method: string): number[] {
  const values: number[] = [];
  const visit = (current: ts.Node): void => {
    if (ts.isCallExpression(current) && ts.isPropertyAccessExpression(current.expression) && current.expression.name.text === method) {
      const value = current.arguments[0];
      if (value && ts.isNumericLiteral(value)) values.push(Number(value.text));
    }
    ts.forEachChild(current, visit);
  };
  visit(node);
  return values;
}

function llmSchema(name: string | undefined): boolean {
  return Boolean(name && /(?:Tool|Input|Output|Args|Argument|Request|Response|Prompt|Result)Schema$/i.test(name));
}

function schemaName(node: ts.Node): string | undefined {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (ts.isVariableDeclaration(current) && ts.isIdentifier(current.name)) return current.name.text;
    current = current.parent;
  }
  return undefined;
}

function outerSchemaCall(node: ts.CallExpression): ts.CallExpression {
  let current = node;
  while (ts.isCallExpression(current.parent) && ts.isPropertyAccessExpression(current.parent.expression) && current.parent.expression.expression === current) {
    current = current.parent;
  }
  return current;
}

function isInsideLoop(node: ts.Node): boolean {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (ts.isForStatement(current) || ts.isForOfStatement(current) || ts.isForInStatement(current) || ts.isWhileStatement(current) || ts.isDoStatement(current)) return true;
    current = current.parent;
  }
  return false;
}

export function scanZodSource(fileName: string, source: string): ZodDiagnostic[] {
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const aliases = importedZodNames(sourceFile);
  if (aliases.size === 0) return [];

  const diagnostics: ZodDiagnostic[] = [];
  const schemaIdentifiers = new Set<string>();
  const zodAliasPattern = [...aliases].map((alias) => alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const interfaces = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!declaration.initializer || !ts.isIdentifier(declaration.name)) continue;
      if (new RegExp(`\\b(?:${zodAliasPattern})\\.(?:object|string|number|boolean|array|enum|lazy|coerce)\\b`).test(declaration.initializer.getText(sourceFile))) {
        schemaIdentifiers.add(declaration.name.text);
      }
    }
  }
  for (const statement of sourceFile.statements) {
    if (ts.isInterfaceDeclaration(statement)) interfaces.add(statement.name.text);
    if (ts.isTypeAliasDeclaration(statement)) interfaces.add(statement.name.text);
  }

  const add = (node: ts.Node, code: `ZOD-${string}`, severity: ZodDiagnosticSeverity, message: string, fix?: ZodTextEdit): void => {
    const start = node.getStart(sourceFile);
    const end = node.getEnd();
    const point = sourceFile.getLineAndCharacterOfPosition(start);
    diagnostics.push({
      code,
      severity,
      message,
      start,
      end,
      line: point.line + 1,
      column: point.character + 1,
      fixes: fix ? [fix] : [],
    });
  };

  const visit = (node: ts.Node): void => {
    const directObject = isCallOf(node, aliases, "object");
    const extendsObject = ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "extend";
    if (directObject || extendsObject) {
      const name = schemaName(node);
      const isLlm = llmSchema(name);
      const outer = directObject ? outerSchemaCall(node) : node;
      const text = propertyText(outer, sourceFile);
      if (directObject && !/\.(?:strict|passthrough|catchall)\s*\(/.test(text)) {
        add(node, "ZOD-002", "warning", `Zod object${name ? ` '${name}'` : ""} does not declare unknown-key behavior.`, {
          start: outer.getEnd(), end: outer.getEnd(), newText: ".strict()", title: "Reject unknown keys with .strict()",
        });
      }
      const object = node.arguments[0];
      if (object && ts.isObjectLiteralExpression(object)) {
        const properties = object.properties.filter(ts.isPropertyAssignment);
        const names = properties.map((property) => propertyName(property.name, sourceFile));
        for (const property of properties) {
          const expression = propertyText(property.initializer, sourceFile);
          const field = propertyName(property.name, sourceFile);
          if (new RegExp(`\\b(?:${zodAliasPattern})\\.(?:date|bigint|map|set|symbol|function)\\s*\\(|\\.transform\\s*\\(`).test(expression)) {
            add(property, "ZOD-001", "error", `Field '${field}' is not directly representable in JSON Schema or LLM Structured Outputs.`);
          }
          if (/\.min\s*\(|\.max\s*\(/.test(expression)) {
            const minimum = findChainValues(property.initializer, "min");
            const maximum = findChainValues(property.initializer, "max");
            if (minimum.length > 0 && maximum.length > 0 && Math.max(...minimum) > Math.min(...maximum)) {
              add(property, "ZOD-004", "error", `Field '${field}' has contradictory min/max constraints.`);
            }
          }
          if (/\.(?:enum)\s*\(\s*\[\s*\]\s*\)/.test(expression)) {
            add(property, "ZOD-004", "error", `Field '${field}' defines an empty enum.`);
          }
          if (/\.optional\s*\(/.test(expression) && !/\.(?:nullable|nullish)\s*\(/.test(expression)) {
            add(property, "ZOD-003", "warning", `Field '${field}' accepts undefined but not JSON null; use .nullish() when null is valid.`, {
              start: property.initializer.getEnd(), end: property.initializer.getEnd(), newText: ".nullable()", title: "Also accept JSON null",
            });
            if (isLlm) add(property, "ZOD-008", "error", `Field '${field}' is optional in an LLM schema, which conflicts with common strict-mode required-key contracts.`);
          }
          if (/\.optional\s*\(\s*\)\s*\.default\s*\(/.test(expression)) {
            add(property, "ZOD-009", "warning", `Field '${field}' has redundant .optional().default(...); normalize it to .default(...) in Zod v4.`);
          }
          if (isLlm && !/\.describe\s*\(/.test(expression)) {
            add(property, "ZOD-007", "information", `LLM field '${field}' has no semantic .describe(...) metadata.`, {
              start: property.initializer.getEnd(), end: property.initializer.getEnd(), newText: `.describe(${JSON.stringify(field)})`, title: "Add field description",
            });
          }
        }
        if (isLlm) {
          const answer = names.findIndex((field) => /^(?:answer|result|conclusion)$/i.test(field));
          const reasoning = names.findIndex((field) => /^(?:reasoning|thought|analysis)$/i.test(field));
          if (answer >= 0 && reasoning >= 0 && answer < reasoning) {
            add(node, "ZOD-008", "warning", "LLM reasoning fields should appear before final answer fields so generated output follows the requested order.");
          }
        }
      }
    }

    if (isCallOf(node, aliases, "lazy")) {
      const declaration = node.parent && ts.isVariableDeclaration(node.parent) ? node.parent : undefined;
      if (!declaration?.type) add(node, "ZOD-006", "error", "Recursive z.lazy() schemas should have an explicit z.ZodType<T> annotation.");
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isPropertyAccessExpression(node.expression.expression)
      && isZodMember(node.expression.expression, aliases, "coerce")
      && node.expression.name.text === "boolean") {
      add(node, "ZOD-010", "warning", "z.coerce.boolean() is truthy for non-empty strings including 'false' and '0'; prefer explicit string validation.");
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ["parse", "safeParse"].includes(node.expression.name.text)
      && ts.isIdentifier(node.expression.expression)
      && schemaIdentifiers.has(node.expression.expression.text)
      && isInsideLoop(node)) {
      add(node, "ZOD-011", "information", "Repeated parse()/safeParse() inside a loop may benefit from z.compile() outside the loop.");
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!declaration.initializer || !ts.isIdentifier(declaration.name)) continue;
      const schema = declaration.name.text.match(/^(.*)Schema$/)?.[1];
      if (schema && interfaces.has(schema) && propertyText(declaration.initializer, sourceFile).includes(".object(")) {
        add(declaration, "ZOD-005", "warning", `Type '${schema}' duplicates '${declaration.name.text}'; prefer z.infer<typeof ${declaration.name.text}>.`);
      }
    }
  }

  diagnostics.sort((left, right) => left.start - right.start || left.code.localeCompare(right.code) || left.message.localeCompare(right.message));
  return diagnostics;
}
