import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { parseOpenApi } from "./parser.js";
import { HTTP_METHODS } from "./types.js";

export interface OpenApiSnapshot {
  version: string;
  operations: Record<string, { operationId: string | null; requestRequired: string[] }>;
  schemas: Record<string, { properties: string[]; required: string[] }>;
}

export function createOpenApiSnapshot(source: string, filePath = "openapi.yaml"): OpenApiSnapshot {
  const root = parseOpenApi(filePath, source).root;
  const operations: OpenApiSnapshot["operations"] = {};
  const paths = root.paths && typeof root.paths === "object" && !Array.isArray(root.paths) ? root.paths as Record<string, unknown> : {};
  for (const [routePath, pathItem] of Object.entries(paths)) {
    if (!pathItem || typeof pathItem !== "object" || Array.isArray(pathItem)) continue;
    for (const [method, operation] of Object.entries(pathItem)) {
      if (!HTTP_METHODS.has(method.toLowerCase()) || !operation || typeof operation !== "object" || Array.isArray(operation)) continue;
      const item = operation as Record<string, any>;
      const schema = item.requestBody?.content?.["application/json"]?.schema ?? {};
      operations[`${method.toUpperCase()} ${routePath}`] = {
        operationId: typeof item.operationId === "string" ? item.operationId : null,
        requestRequired: Array.isArray(schema.required) ? schema.required.filter((value: unknown): value is string => typeof value === "string") : []
      };
    }
  }
  const schemas: OpenApiSnapshot["schemas"] = {};
  const componentSchemas = (root.components as Record<string, unknown> | undefined)?.schemas;
  if (componentSchemas && typeof componentSchemas === "object" && !Array.isArray(componentSchemas)) {
    for (const [name, schemaValue] of Object.entries(componentSchemas)) {
      if (!schemaValue || typeof schemaValue !== "object" || Array.isArray(schemaValue)) continue;
      const schema = schemaValue as Record<string, unknown>;
      schemas[name] = {
        properties: schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties) ? Object.keys(schema.properties) : [],
        required: Array.isArray(schema.required) ? schema.required.filter((value): value is string => typeof value === "string") : []
      };
    }
  }
  return { version: String(root.openapi ?? "missing"), operations, schemas };
}

export function detectOpenApiRegressions(filePath: string, previous: OpenApiSnapshot, next: OpenApiSnapshot): XrayAnomaly[] {
  const issues: XrayAnomaly[] = [];
  const add = (message: string, target: string, evidence: Record<string, string | number | boolean | null>): void => {
    issues.push({
      id: `oapi-009-${target}-${message.slice(0, 24)}`,
      code: "OAPI-009",
      severity: "error",
      unitIndex: 0,
      targetIds: [filePath],
      message,
      evidence: { file: filePath, target, ...evidence },
      location: { line: 1, column: 1 },
      remediationHint: "Restore the removed contract member or record an explicit human-approved breaking change."
    });
  };
  for (const operation of Object.keys(previous.operations)) {
    if (!(operation in next.operations)) add(`Breaking regression: operation ${operation} was removed.`, operation, { kind: "operation" });
  }
  for (const [schemaName, schema] of Object.entries(previous.schemas)) {
    const current = next.schemas[schemaName];
    if (!current) {
      add(`Breaking regression: schema ${schemaName} was removed.`, schemaName, { kind: "schema" });
      continue;
    }
    for (const property of schema.properties) if (!current.properties.includes(property)) add(`Breaking regression: property ${schemaName}.${property} was removed.`, `${schemaName}.${property}`, { kind: "property" });
    for (const property of schema.required) if (!current.required.includes(property)) add(`Breaking regression: required field ${schemaName}.${property} became optional.`, `${schemaName}.${property}`, { kind: "required" });
  }
  return issues;
}

export async function saveOpenApiSnapshot(specFile: string, outputFile: string): Promise<void> {
  const source = await readFile(path.resolve(specFile), "utf8");
  await writeFile(path.resolve(outputFile), `${JSON.stringify(createOpenApiSnapshot(source, specFile), null, 2)}\n`, "utf8");
}

export async function checkOpenApiSnapshot(specFile: string, snapshotFile: string): Promise<XrayAnomaly[]> {
  const absoluteSpec = path.resolve(specFile);
  const [source, snapshotText] = await Promise.all([readFile(absoluteSpec, "utf8"), readFile(path.resolve(snapshotFile), "utf8")]);
  return detectOpenApiRegressions(absoluteSpec, JSON.parse(snapshotText) as OpenApiSnapshot, createOpenApiSnapshot(source, absoluteSpec));
}
