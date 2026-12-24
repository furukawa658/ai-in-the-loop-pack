import { parseZodSchemaContracts, type ZodFieldContract } from "@ai-in-the-loop/xray-core";
import ts from "typescript";
import { scanZodSource, ZodTextEdit } from "./analyzer";

export type LlmProvider = "openai" | "anthropic" | "gemini" | "universal";

type FieldModel = ZodFieldContract;

interface SchemaModel {
  name: string;
  fields: Map<string, FieldModel>;
  strict: boolean;
  dependencies: Set<string>;
}

function sourceFile(fileName: string, source: string): ts.SourceFile {
  return ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}

function declarations(file: ts.SourceFile): Map<string, ts.Expression> {
  const result = new Map<string, ts.Expression>();
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer) result.set(declaration.name.text, declaration.initializer);
    }
  }
  return result;
}

function schemaModels(fileName: string, source: string): Map<string, SchemaModel> {
  const models = new Map<string, SchemaModel>();
  for (const contract of parseZodSchemaContracts(fileName, source)) {
    models.set(contract.name, {
      name: contract.name,
      fields: new Map(contract.fields.map((field) => [field.name, field])),
      strict: contract.strict,
      dependencies: new Set(contract.dependencies)
    });
  }
  return models;
}

function toJsonProperty(field: FieldModel, forceNullable = false): Record<string, unknown> {
  const jsonType = field.type === "datetime" || field.type === "uuid" ? "string" : field.type;
  const json: Record<string, unknown> = { type: (field.nullable || forceNullable) ? [jsonType, "null"] : jsonType };
  if (jsonType === "string") {
    if (field.minLength !== undefined) json.minLength = field.minLength;
    if (field.maxLength !== undefined) json.maxLength = field.maxLength;
  } else {
    if (field.minimum !== undefined) json.minimum = field.minimum;
    if (field.maximum !== undefined) json.maximum = field.maximum;
    if (field.exclusiveMinimum) json.exclusiveMinimum = field.minimum;
  }
  if (field.format) json.format = field.format;
  if (field.enumValues) json.enum = field.enumValues;
  return json;
}

function toJsonSchema(model: SchemaModel, strictForProvider = false): Record<string, any> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const field of model.fields.values()) {
    properties[field.name] = toJsonProperty(field, strictForProvider && field.optional);
    if (!field.optional || strictForProvider) required.push(field.name);
  }
  return { type: "object", properties, required, additionalProperties: strictForProvider ? false : !model.strict };
}

export function previewZodAsJsonSchema(fileName: string, source: string, schemaName?: string): { schemas: Array<{ name: string; schema: Record<string, unknown>; dependencies: string[] }> } {
  const models = schemaModels(fileName, source);
  return { schemas: [...models.values()].filter((model) => !schemaName || model.name === schemaName).map((model) => ({ name: model.name, schema: toJsonSchema(model), dependencies: [...model.dependencies] })) };
}

export interface ZodFuzzCase {
  schema: string;
  field: string;
  category: "boundary" | "null" | "undefined" | "shape";
  value: unknown;
}

export function fuzzZodSchemas(fileName: string, source: string, schemaName?: string): { cases: ZodFuzzCase[] } {
  const cases: ZodFuzzCase[] = [];
  for (const model of schemaModels(fileName, source).values()) {
    if (schemaName && model.name !== schemaName) continue;
    for (const field of model.fields.values()) {
      if (field.minimum !== undefined) {
        cases.push({ schema: model.name, field: field.name, category: "boundary", value: field.minimum - 1 });
        cases.push({ schema: model.name, field: field.name, category: "boundary", value: field.minimum });
      }
      if (field.maximum !== undefined) cases.push({ schema: model.name, field: field.name, category: "boundary", value: field.maximum + 1 });
      if (field.minLength !== undefined) cases.push({ schema: model.name, field: field.name, category: "boundary", value: "x".repeat(Math.max(0, field.minLength - 1)) });
      cases.push({ schema: model.name, field: field.name, category: "null", value: null });
      if (field.optional) cases.push({ schema: model.name, field: field.name, category: "undefined", value: undefined });
    }
  }
  return { cases };
}

export function compileZodForLlmProvider(fileName: string, source: string, schemaName: string, provider: LlmProvider): { provider: LlmProvider; schema: Record<string, any>; notes: string[] } {
  const model = schemaModels(fileName, source).get(schemaName);
  if (!model) return { provider, schema: {}, notes: [`Schema '${schemaName}' was not resolved.`] };
  const schema = toJsonSchema(model, true);
  const notes = ["All properties are required for strict Structured Outputs contracts; optional fields are represented as nullable when applicable."];
  if (provider === "gemini") {
    schema.propertyOrdering = [...model.fields.keys()];
    notes.push("Gemini propertyOrdering follows source declaration order.");
  }
  if (provider === "anthropic") notes.push("Anthropic JSON schema keywords should be validated by the receiving tool boundary.");
  return { provider, schema, notes };
}

export function sliceZodSchema(fileName: string, source: string, schemaName: string): { schema: string; dependencies: string[]; source: string[] } {
  const file = sourceFile(fileName, source);
  const declarationMap = declarations(file);
  const model = schemaModels(fileName, source).get(schemaName);
  const wanted = new Set([schemaName, ...(model?.dependencies ?? [])]);
  const snippets: string[] = [];
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    if (statement.declarationList.declarations.some((declaration) => ts.isIdentifier(declaration.name) && wanted.has(declaration.name.text))) snippets.push(statement.getText(file));
  }
  for (const dependency of model?.dependencies ?? []) if (!declarationMap.has(dependency)) snippets.push(`// unresolved: ${dependency}`);
  return { schema: schemaName, dependencies: [...(model?.dependencies ?? [])], source: snippets };
}

export function applyZodFixes(fileName: string, source: string): { source: string; appliedFixes: number; remaining: ReturnType<typeof scanZodSource> } {
  const unique = new Map<string, ZodTextEdit>();
  for (const diagnostic of scanZodSource(fileName, source)) {
    for (const fix of diagnostic.fixes) unique.set(`${fix.start}:${fix.end}:${fix.newText}`, fix);
  }
  const fixes = [...unique.values()].sort((left, right) => right.start - left.start || right.end - left.end);
  let healed = source;
  for (const fix of fixes) healed = `${healed.slice(0, fix.start)}${fix.newText}${healed.slice(fix.end)}`;
  return { source: healed, appliedFixes: fixes.length, remaining: scanZodSource(fileName, healed) };
}
