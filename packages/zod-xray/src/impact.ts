import path from "node:path";
import ts from "typescript";
import { stageResult, type ContractChange, type FieldShape, type ImpactCertainty, type StageResult, type Unresolved } from "@ai-in-the-loop/xray-core";

export interface ZodField {
  shape: FieldShape;
  line: number;
  column: number;
  // Fields of inline array elements, kept apart because contracts do not flatten arrays.
  items?: Record<string, ZodField>;
}

export interface ZodSchemaInfo {
  id: string;
  file: string;
  name: string;
  line: number;
  column: number;
  exported: boolean;
  fields: Record<string, ZodField>;
  root?: FieldShape;
  metaId?: string;
  aliasOf?: string;
  opaque: string[];
}

export interface ZodTarget {
  schemaId: string;
  file: string;
  name: string;
  line: number;
  column: number;
  certainty: ImpactCertainty;
  evidence: string;
  field?: { name: string; present: boolean; line?: number; column?: number; shape?: FieldShape };
}

export interface ContractShapes {
  name: string;
  fields: Record<string, FieldShape>;
  root?: FieldShape;
}

export interface SourceText {
  file: string;
  text: string;
}

const NEUTRAL = new Set(["strict", "strip", "passthrough", "loose", "catchall", "describe", "meta", "brand", "readonly", "refine", "superRefine", "check", "min", "max", "length", "regex", "trim", "toLowerCase", "toUpperCase", "startsWith", "endsWith", "includes", "positive", "negative", "nonnegative", "nonpositive", "finite", "safe", "multipleOf", "gt", "gte", "lt", "lte", "nonempty", "register", "catch"]);
const FORMATS = new Set(["email", "url", "uuid", "datetime", "date", "time", "ip", "cuid", "ulid"]);
const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", "/index.ts", "/index.tsx"];
// Schema constructors whose shape is not analyzed; other z.* calls are helpers, not schemas.
const UNANALYZED = new Set(["union", "xor", "discriminatedUnion", "intersection", "tuple", "record", "partialRecord", "looseRecord", "map", "set", "custom", "instanceof", "preprocess", "pipe", "nativeEnum", "templateLiteral", "function", "promise", "transform"]);
const OPAQUE_SCALARS = new Set(["date", "bigint", "symbol", "any", "unknown", "never", "null", "undefined", "void", "nan", "file", "json", "stringbool"]);
// Members that yield data or parts of a schema rather than a new schema.
const NOT_A_SCHEMA = new Set(["parse", "safeParse", "parseAsync", "safeParseAsync", "spa", "shape", "options", "enum", "def", "_def", "toJSONSchema"]);

interface Step { name: string; args: readonly ts.Expression[]; node: ts.Node }
interface Built { fields: Record<string, ZodField>; shape: FieldShape; root: boolean; opaque: string[]; metaId?: string; aliasOf?: string; items?: Record<string, ZodField> }

interface Module {
  file: string;
  source: ts.SourceFile;
  zod: Set<string>;
  declarations: Map<string, ts.VariableDeclaration>;
  imports: Map<string, { specifier: string; name: string }>;
  reexports: Array<{ specifier: string; names?: Map<string, string> }>;
  exported: Set<string>;
}

function chain(expression: ts.Expression): { root: ts.Expression; steps: Step[] } {
  const steps: Step[] = [];
  let current: ts.Expression = expression;
  for (;;) {
    if (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isNonNullExpression(current)) current = current.expression;
    else if (ts.isCallExpression(current) && ts.isPropertyAccessExpression(current.expression)) {
      steps.unshift({ name: current.expression.name.text, args: current.arguments, node: current });
      current = current.expression.expression;
    } else if (ts.isPropertyAccessExpression(current)) {
      steps.unshift({ name: current.name.text, args: [], node: current });
      current = current.expression;
    } else return { root: current, steps };
  }
}

// Array item trees are never mutated, so they are shared; cloning them grows exponentially with reuse.
function copyFields(fields: Record<string, ZodField>): Record<string, ZodField> {
  return Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, { ...field, shape: { ...field.shape } }]));
}

function copy(built: Built): Built {
  return { ...built, shape: { ...built.shape }, opaque: [...built.opaque], fields: copyFields(built.fields) };
}

function readModule(input: SourceText): Module {
  const source = ts.createSourceFile(input.file, input.text, ts.ScriptTarget.Latest, true, input.file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const module: Module = { file: input.file, source, zod: new Set(), declarations: new Map(), imports: new Map(), reexports: [], exported: new Set() };
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && statement.importClause) {
      const specifier = statement.moduleSpecifier.text;
      const isZod = /^zod(?:\/.*)?$/.test(specifier);
      const bindings = statement.importClause.namedBindings;
      if (isZod && statement.importClause.name) module.zod.add(statement.importClause.name.text);
      if (bindings && ts.isNamespaceImport(bindings) && isZod) module.zod.add(bindings.name.text);
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          const name = (element.propertyName ?? element.name).text;
          // Frameworks and local modules re-export zod as `z`.
          if (name === "z") module.zod.add(element.name.text);
          else module.imports.set(element.name.text, { specifier, name });
        }
      }
    } else if (ts.isVariableStatement(statement)) {
      const exported = Boolean(statement.modifiers?.some((item) => item.kind === ts.SyntaxKind.ExportKeyword));
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name)) continue;
        module.declarations.set(declaration.name.text, declaration);
        if (exported) module.exported.add(declaration.name.text);
      }
    } else if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const element of statement.exportClause.elements) module.exported.add((element.propertyName ?? element.name).text);
    } else if (ts.isExportDeclaration(statement) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
      const clause = statement.exportClause;
      const names = clause && ts.isNamedExports(clause)
        ? new Map(clause.elements.map((element) => [element.name.text, (element.propertyName ?? element.name).text]))
        : undefined;
      module.reexports.push({ specifier: statement.moduleSpecifier.text, ...(names ? { names } : {}) });
    }
  }
  return module;
}

export function analyzeZod(
  sources: SourceText[],
  // Resolves a module specifier to one of the source files, including path aliases.
  resolve?: (specifier: string, from: string) => string | undefined
): { schemas: ZodSchemaInfo[]; blindSpots: Unresolved[] } {
  const modules = new Map(sources.map((input) => [input.file, readModule(input)]));
  const cache = new Map<string, Built | undefined>();
  const blindSpots: Unresolved[] = [];

  const load = (from: Module, specifier: string): Module | undefined => {
    const resolved = resolve?.(specifier, from.file);
    if (resolved !== undefined) return modules.get(resolved);
    if (!specifier.startsWith(".")) return undefined;
    const base = path.posix.join(path.posix.dirname(from.file), specifier.replace(/\.[mc]?jsx?$/, ""));
    for (const candidate of [base, ...EXTENSIONS.map((extension) => base + extension)]) {
      const found = modules.get(candidate);
      if (found) return found;
    }
    return undefined;
  };

  const exportedFrom = (module: Module, name: string, seen: Set<Module>): { module: Module; name: string } | undefined => {
    if (module.declarations.has(name)) return { module, name };
    if (seen.has(module)) return undefined;
    seen.add(module);
    for (const item of module.reexports) {
      const original = item.names ? item.names.get(name) : name;
      const target = original === undefined ? undefined : load(module, item.specifier);
      const found = target ? exportedFrom(target, original!, seen) : undefined;
      if (found) return found;
    }
    return undefined;
  };

  const resolveName = (module: Module, name: string): { module: Module; name: string } | undefined => {
    if (module.declarations.has(name)) return { module, name };
    const imported = module.imports.get(name);
    const target = imported ? load(module, imported.specifier) : undefined;
    return target ? exportedFrom(target, imported!.name, new Set()) : undefined;
  };

  const position = (module: Module, node: ts.Node): { line: number; column: number } => {
    const point = module.source.getLineAndCharacterOfPosition(node.getStart(module.source));
    return { line: point.line + 1, column: point.character + 1 };
  };

  const build = (module: Module, name: string): Built | undefined => {
    const key = `${module.file}#${name}`;
    if (cache.has(key)) return cache.get(key);
    // Placeholder stops self references such as z.lazy(() => Node).
    cache.set(key, { fields: {}, shape: { type: "object", required: true, nullable: false, ref: name }, root: false, opaque: [] });
    const initializer = module.declarations.get(name)?.initializer;
    const result = initializer ? evaluate(module, initializer) : undefined;
    cache.set(key, result);
    return result;
  };

  const evaluate = (module: Module, expression: ts.Expression): Built | undefined => {
    const { root, steps } = chain(expression);
    if (!ts.isIdentifier(root)) return undefined;
    let built: Built = { fields: {}, shape: { type: "unknown", required: true, nullable: false }, root: true, opaque: [] };
    let rest = steps;

    if (module.zod.has(root.text)) {
      let index = 0;
      let coerced = false;
      let iso = false;
      while (rest[index]?.name === "coerce" || rest[index]?.name === "iso") {
        if (rest[index]!.name === "coerce") coerced = true;
        else iso = true;
        index += 1;
      }
      const head = rest[index];
      if (!head) return undefined;
      rest = rest.slice(index + 1);
      if (!apply(module, built, head, iso)) return undefined;
      if (coerced && built.shape.type === "unknown") return undefined;
    } else {
      const local = resolveName(module, root.text);
      if (!local) {
        const [first] = steps;
        const derives = first && /^(?:extend|safeExtend|pick|omit)$/.test(first.name) && first.args.length === 1 && ts.isObjectLiteralExpression(first.args[0]!);
        if (module.imports.has(root.text) && (derives || (first?.name === "merge" && /Schema$/.test(root.text)))) {
          blindSpots.push({ reason: `${module.file}: schema derived from an import that cannot be resolved (${root.text})`, span: { file: module.file, ...position(module, expression) } });
        }
        return undefined;
      }
      if (steps.some((step) => NOT_A_SCHEMA.has(step.name))) return undefined;
      const base = build(local.module, local.name);
      if (!base) return undefined;
      built = copy(base);
      delete built.metaId;
      if (steps.length === 0) built.aliasOf = `${local.module.file}#${local.name}`;
    }

    for (const step of rest) modify(module, built, step);
    return built;
  };

  const member = (module: Module, expression: ts.Expression): Built => {
    return evaluate(module, expression) ?? { fields: {}, shape: { type: "unknown", required: true, nullable: false }, root: true, opaque: [`unsupported expression: ${expression.getText(module.source).slice(0, 80)}`] };
  };

  const addObject = (module: Module, built: Built, literal: ts.Expression | undefined): void => {
    built.root = false;
    built.shape = { ...built.shape, type: "object" };
    if (!literal || !ts.isObjectLiteralExpression(literal)) {
      built.opaque.push("object shape is not a literal");
      return;
    }
    for (const property of literal.properties) {
      if (ts.isSpreadAssignment(property)) {
        const spread = property.expression;
        const local = ts.isPropertyAccessExpression(spread) && spread.name.text === "shape" && ts.isIdentifier(spread.expression) ? resolveName(module, spread.expression.text) : undefined;
        const source = local ? build(local.module, local.name) : undefined;
        if (source) {
          Object.assign(built.fields, copyFields(source.fields));
          built.opaque.push(...source.opaque);
        } else built.opaque.push(`spread ${spread.getText(module.source).slice(0, 60)}`);
        continue;
      }
      let value: ts.Expression | undefined;
      if (ts.isPropertyAssignment(property)) value = property.initializer;
      else if (ts.isShorthandPropertyAssignment(property)) value = property.name;
      else if (ts.isGetAccessorDeclaration(property)) value = property.body?.statements.find(ts.isReturnStatement)?.expression;
      const key = property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name) || ts.isNumericLiteral(property.name)) ? property.name.text : undefined;
      if (key === undefined || !value) {
        built.opaque.push("computed or unsupported property");
        continue;
      }
      const child = member(module, value);
      const root = chain(value).root;
      const inline = ts.isIdentifier(root) && module.zod.has(root.text);
      const shape = { ...child.shape, ...(!inline && ts.isIdentifier(root) ? { ref: root.text } : {}) };
      built.fields[key] = { shape, ...position(module, property), ...(child.items ? { items: child.items } : {}) };
      // Referenced schemas are compared on their own, matching how $ref components are treated.
      if (inline) for (const [name, field] of Object.entries(child.fields)) built.fields[`${key}.${name}`] = field;
      // Only an incomplete nested field set blocks matching; an unreadable scalar stays "unknown".
      if (inline && !child.root) built.opaque.push(...child.opaque.map((reason) => `${key}: ${reason}`));
    }
  };

  const literalValues = (argument: ts.Expression | undefined): string[] | undefined => {
    const items = argument && ts.isAsExpression(argument) ? argument.expression : argument;
    if (!items) return undefined;
    if (ts.isStringLiteralLike(items) || ts.isNumericLiteral(items)) return [items.text];
    if (ts.isArrayLiteralExpression(items) && items.elements.every((item) => ts.isStringLiteralLike(item) || ts.isNumericLiteral(item))) {
      return items.elements.map((item) => (item as ts.StringLiteral).text).sort();
    }
    return undefined;
  };

  // Returns false when the call does not construct a schema.
  function apply(module: Module, built: Built, step: Step, iso: boolean): boolean {
    const [first] = step.args;
    const set = (type: string, format?: string): true => { built.shape = { ...built.shape, type, ...(format ? { format } : {}) }; return true; };
    if (step.name === "object" || step.name === "strictObject" || step.name === "looseObject") { addObject(module, built, first); return true; }
    if (step.name === "string") return set("string");
    if (iso) return set("string", step.name === "datetime" ? "date-time" : step.name);
    if (FORMATS.has(step.name)) return set("string", step.name === "url" ? "uri" : step.name);
    if (step.name === "number") return set("number");
    if (step.name === "int") return set("integer");
    if (step.name === "boolean") return set("boolean");
    if (step.name === "enum" || step.name === "literal") {
      const values = literalValues(first);
      if (!values) built.opaque.push(`${step.name} values are not literals`);
      set("string");
      if (values) built.shape.enum = values;
      return true;
    }
    if (step.name === "array") {
      const item = first ? member(module, first) : undefined;
      if (item && !item.root) built.items = item.fields;
      return set(`array<${item?.shape.ref ?? item?.shape.type ?? "unknown"}>`);
    }
    if (step.name === "lazy" && first && ts.isArrowFunction(first) && !ts.isBlock(first.body) && ts.isIdentifier(first.body)) {
      built.shape.ref = first.body.text;
      return set("object");
    }
    if (step.name === "nullable" || step.name === "optional" || step.name === "nullish") {
      if (first) Object.assign(built, copy(member(module, first)));
      modify(module, built, { ...step, args: [] });
      return true;
    }
    if (OPAQUE_SCALARS.has(step.name)) return set(step.name);
    if (!UNANALYZED.has(step.name) && step.name !== "lazy") return false;
    built.opaque.push(`z.${step.name}() is not analyzed`);
    return true;
  }

  function modify(module: Module, built: Built, step: Step): void {
    const [first] = step.args;
    const keys = (): Set<string> | undefined => first && ts.isObjectLiteralExpression(first)
      ? new Set(first.properties.map((item) => item.name && (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) ? item.name.text : ""))
      : undefined;
    const top = (field: string): string => field.split(".")[0]!;
    switch (step.name) {
      case "optional": built.shape.required = false; return;
      case "nullable": built.shape.nullable = true; return;
      case "nullish": built.shape.required = false; built.shape.nullable = true; return;
      case "default": case "prefault": built.shape.required = false; return;
      case "int": built.shape.type = "integer"; return;
      case "array": built.shape = { type: `array<${built.shape.ref ?? built.shape.type}>`, required: true, nullable: false }; if (!built.root) built.items = built.fields; built.fields = {}; built.root = true; return;
      case "email": case "uuid": built.shape.format = step.name; return;
      case "url": built.shape.format = "uri"; return;
      case "datetime": built.shape.format = "date-time"; return;
      case "shape": return;
      case "extend": case "safeExtend": addObject(module, built, first); return;
      case "merge": {
        const other = first ? member(module, first) : undefined;
        if (other) { Object.assign(built.fields, other.fields); built.opaque.push(...other.opaque); }
        return;
      }
      case "pick": case "omit": {
        const selected = keys();
        if (!selected) { built.opaque.push(`${step.name}() argument is not a literal`); return; }
        built.fields = Object.fromEntries(Object.entries(built.fields).filter(([field]) => selected.has(top(field)) === (step.name === "pick")));
        return;
      }
      case "partial": case "required": {
        const selected = keys();
        for (const [field, value] of Object.entries(built.fields)) {
          if (!field.includes(".") && (!selected || selected.has(field))) value.shape.required = step.name === "required";
        }
        return;
      }
      default:
        if (step.name === "meta" && first && ts.isObjectLiteralExpression(first)) {
          const id = first.properties.find((item): item is ts.PropertyAssignment => ts.isPropertyAssignment(item) && item.name.getText(module.source) === "id");
          if (id && ts.isStringLiteralLike(id.initializer)) built.metaId = id.initializer.text;
        }
        if (!NEUTRAL.has(step.name)) built.opaque.push(`.${step.name}() may change the shape`);
    }
  }

  const output: ZodSchemaInfo[] = [];
  for (const module of modules.values()) {
    if (module.zod.size === 0 && module.imports.size === 0) continue;
    const covered: ts.Node[] = [];
    const usesZod = module.zod.size > 0 || [...module.imports.values()].some((item) => item.specifier.includes("zod"));
    for (const [local, imported] of module.imports) {
      if (/Schema$/.test(imported.name) && !load(module, imported.specifier)) {
        blindSpots.push({ reason: `${module.file}: ${local} is imported from outside the analyzed files`, span: { file: module.file, line: 1, column: 1 } });
      }
    }
    for (const [name, declaration] of module.declarations) {
      const built = build(module, name);
      if (!built) {
        if (usesZod && /schema$/i.test(name) && declaration.initializer) {
          const point = position(module, declaration);
          blindSpots.push({ reason: `${module.file}:${point.line}: ${name} could not be analyzed`, span: { file: module.file, ...point } });
        }
        continue;
      }
      covered.push(declaration);
      output.push({
        id: `${module.file}#${name}`,
        file: module.file,
        name,
        ...position(module, declaration),
        exported: module.exported.has(name),
        fields: built.fields,
        ...(built.root ? { root: built.shape } : {}),
        ...(built.metaId ? { metaId: built.metaId } : {}),
        ...(built.aliasOf ? { aliasOf: built.aliasOf } : {}),
        opaque: [...new Set(built.opaque)]
      });
    }
    // Object schemas declared anywhere else (functions, containers, default exports) are not compared.
    const visit = (node: ts.Node): void => {
      if (covered.includes(node)) return;
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression)
        && module.zod.has(node.expression.expression.text) && /^(?:object|strictObject|looseObject)$/.test(node.expression.name.text)) {
        const point = position(module, node);
        blindSpots.push({ reason: `${module.file}:${point.line}: zod object outside a top-level schema declaration`, span: { file: module.file, ...point } });
        return;
      }
      ts.forEachChild(node, visit);
    };
    if (module.zod.size > 0) visit(module.source);
  }
  return { schemas: output.sort((left, right) => left.id < right.id ? -1 : 1), blindSpots };
}

const normalize = (name: string): string => name.replace(/(?:Zod)?Schema$/i, "").replace(/^z(?=[A-Z])/, "").replace(/[_-]/g, "").toLowerCase();

function sameShape(left: FieldShape, right: FieldShape): boolean {
  const base = (value: string): string => value === "integer" ? "number" : value.startsWith("array<") ? "array" : value;
  return base(left.type) === base(right.type) && JSON.stringify(left.enum) === JSON.stringify(right.enum);
}

function score(schema: ZodSchemaInfo, contract: ContractShapes): { overlap: number; shared: number; exact: boolean; size: number } {
  if (contract.root) {
    const exact = Boolean(schema.root && sameShape(schema.root, contract.root) && contract.root.enum);
    const similar = schema.root && sameShape({ ...schema.root, enum: undefined }, { ...contract.root, enum: undefined });
    return { overlap: exact ? 1 : similar ? 0.5 : 0, shared: 0, exact, size: contract.root.enum?.length ?? 0 };
  }
  if (schema.root) return { overlap: 0, shared: 0, exact: false, size: 0 };
  const left = Object.keys(schema.fields);
  const right = Object.keys(contract.fields);
  const shared = right.filter((field) => Object.hasOwn(schema.fields, field));
  const union = new Set([...left, ...right]).size;
  const overlap = union === 0 ? 0 : shared.length / union;
  return { overlap, shared: shared.length, exact: overlap === 1 && right.every((field) => sameShape(schema.fields[field]!.shape, contract.fields[field]!)), size: right.length };
}

interface Match { schema: ZodSchemaInfo; certainty: ImpactCertainty; evidence: string }

export function matchSchema(names: string[], versions: ContractShapes[], schemas: ZodSchemaInfo[], property?: string): { matches: Match[]; unresolved: Unresolved[] } {
  const matches: Match[] = [];
  const unresolved: Unresolved[] = [];
  const lookalikes: Unresolved[] = [];
  for (const schema of schemas) {
    const span = { file: schema.file, line: schema.line, column: schema.column };
    const named = names.some((name) => normalize(schema.name) === normalize(name));
    if (schema.metaId !== undefined && names.includes(schema.metaId)) {
      matches.push({ schema, certainty: "confirmed", evidence: `explicit .meta({ id: "${schema.metaId}" })` });
      continue;
    }
    if (schema.opaque.length > 0 && named) {
      unresolved.push({ reason: `${schema.id} could not be fully analyzed: ${schema.opaque.join("; ")}`, span });
      continue;
    }
    const scores = versions.map((version) => score(schema, version)).sort((left, right) => Number(right.exact) - Number(left.exact) || right.overlap - left.overlap);
    const best = scores[0] ?? { overlap: 0, shared: 0, exact: false, size: 0 };
    if (named && best.exact) matches.push({ schema, certainty: "confirmed", evidence: "name, field set, and field types match" });
    else if (named && best.overlap >= 0.5) {
      const basis = best.shared > 0 ? `${Math.round(best.overlap * 100)}% field overlap` : "same base type, values differ";
      matches.push({ schema, certainty: "candidate", evidence: `name matches; ${basis}` });
    } else if (named) unresolved.push({ reason: `${schema.id} has a matching name but different fields or type; not treated as the same schema`, span });
    else if (best.exact && best.size >= 2) matches.push({ schema, certainty: "candidate", evidence: "field set and types match under a different name" });
    else if (best.shared >= 2 && (best.overlap >= 0.5 || (property !== undefined && Object.hasOwn(schema.fields, property)))) {
      lookalikes.push({ reason: `${schema.id} shares fields under a different name; not proven to be the same schema`, span });
    }
  }
  // A schema that an alias points to is the same candidate, not a competing one.
  const origins = new Set(matches.filter((item) => item.certainty === "confirmed").map((item) => item.schema.aliasOf ?? item.schema.id));
  // Once the name identifies a schema, unrelated look-alikes are listed rather than traced.
  if (origins.size > 0) {
    const others = matches.filter((item) => item.evidence.endsWith("different name") && !origins.has(item.schema.aliasOf ?? item.schema.id));
    if (others.length > 0) {
      matches.splice(0, matches.length, ...matches.filter((item) => !others.includes(item)));
      unresolved.push({ reason: `${others.length} schema(s) with the same fields under other names were not traced: ${others.slice(0, 5).map((item) => item.schema.id).join(", ")}` });
    }
  }
  if (origins.size > 1) {
    for (const item of matches) {
      if (item.certainty !== "confirmed" || item.evidence.startsWith("explicit")) continue;
      item.certainty = "candidate";
      item.evidence += "; ambiguous between several schemas";
    }
  }
  if (matches.length === 0) {
    unresolved.push(...lookalikes);
    const opaque = schemas.filter((item) => item.opaque.length > 0);
    if (unresolved.length === 0 && opaque.length > 0) unresolved.push({ reason: `no match, but ${opaque.length} schema(s) could not be analyzed: ${opaque.slice(0, 5).map((item) => item.id).join(", ")}` });
  }
  return { matches, unresolved };
}

function parentPath(property: string): string {
  return property.slice(0, property.lastIndexOf("."));
}

// Looks a dotted property up, descending into inline array elements.
function lookup(fields: Record<string, ZodField>, property: string): ZodField | undefined {
  if (Object.hasOwn(fields, property)) return fields[property];
  for (const [name, field] of Object.entries(fields)) {
    if (field.items && property.startsWith(`${name}.`)) return lookup(field.items, property.slice(name.length + 1));
  }
  return undefined;
}

export function matchZodSchemas(change: ContractChange, versionsOf: (schema: string) => ContractShapes[], schemas: ZodSchemaInfo[], blindSpots: Unresolved[] = []): StageResult<ZodTarget> {
  const direct = matchSchema([change.schema, ...change.aliases ?? []], versionsOf(change.schema), schemas, change.property);
  const unresolved = [...direct.unresolved];
  const found = direct.matches.map((match) => ({ ...match, property: change.property }));
  // A change inside a referenced component also reaches schemas that inline it.
  for (const usage of change.usedBy ?? []) {
    const parent = parentPath(usage.property);
    const outer = matchSchema([usage.schema], versionsOf(usage.schema), schemas, usage.property);
    unresolved.push(...outer.unresolved.filter((item) => !unresolved.some((other) => other.reason === item.reason)));
    for (const match of outer.matches) {
      const inlined = lookup(match.schema.fields, usage.property) !== undefined
        || lookup(match.schema.fields, parent)?.items !== undefined
        || Object.keys(match.schema.fields).some((field) => field.startsWith(`${parent}.`));
      if (inlined) found.push({ ...match, property: usage.property });
    }
  }
  if (found.length === 0) unresolved.push(...blindSpots.slice(0, 5));
  const targets = found.map(({ schema, certainty, evidence, property }): ZodTarget => {
    const field = property === undefined ? undefined : lookup(schema.fields, property);
    return {
      schemaId: schema.id,
      file: schema.file,
      name: schema.name,
      line: schema.line,
      column: schema.column,
      certainty,
      evidence,
      ...(property === undefined ? {} : {
        field: field
          ? { name: property, present: true, line: field.line, column: field.column, shape: field.shape }
          : { name: property, present: false }
      })
    };
  });
  return stageResult([...new Map(targets.map((item) => [`${item.schemaId}:${item.field?.name ?? ""}`, item])).values()], unresolved);
}
