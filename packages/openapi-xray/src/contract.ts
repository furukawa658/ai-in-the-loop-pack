import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import type { XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { parseOpenApi } from "./parser.js";

const IGNORED_DIRECTORIES = new Set([".git", "node_modules", "bin", "obj", "dist", "out", "build", "target"]);
const DEFAULT_MAX_FILES = 1000;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

type NormalizedType = "string" | "integer" | "number" | "boolean" | "array" | "object" | "unknown";

export interface CodeEndpoint {
  method: string;
  rawPath: string;
  normalizedPath: string;
  parameterNames: string[];
  filePath: string;
  line: number;
}

export interface CodeProperty {
  name: string;
  type: NormalizedType;
  nullable: boolean;
  optional: boolean;
}

export interface CodeModel {
  name: string;
  properties: Map<string, CodeProperty>;
  filePath: string;
  line: number;
}

export interface ContractScanOptions {
  maxFiles?: number;
  maxBytes?: number;
}

function lineAt(source: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset; index += 1) if (source[index] === "\n") line += 1;
  return line;
}

function normalizeRoute(rawPath: string): { normalizedPath: string; parameterNames: string[] } {
  const parameterNames: string[] = [];
  let clean = rawPath.trim();
  if (!clean.startsWith("/")) clean = `/${clean}`;
  if (clean.length > 1) clean = clean.replace(/\/+$/, "");
  const normalizedPath = clean.split("/").map((segment) => {
    const brace = segment.match(/^\{([^}:?]+)(?::[^}?]+)?\??\}$/);
    if (brace) {
      parameterNames.push(brace[1]!);
      return "{}";
    }
    const colon = segment.match(/^:([A-Za-z0-9_]+)\??$/);
    if (colon) {
      parameterNames.push(colon[1]!);
      return "{}";
    }
    return segment.toLowerCase();
  }).join("/");
  return { normalizedPath, parameterNames };
}

function mapCSharpType(raw: string): Pick<CodeProperty, "type" | "nullable"> {
  let clean = raw.trim();
  let nullable = false;
  if (clean.endsWith("?")) {
    nullable = true;
    clean = clean.slice(0, -1);
  }
  const lower = clean.toLowerCase();
  if (["int", "int16", "int32", "int64", "long", "short", "byte"].includes(lower)) return { type: "integer", nullable };
  if (["decimal", "double", "float", "single"].includes(lower)) return { type: "number", nullable };
  if (["bool", "boolean"].includes(lower)) return { type: "boolean", nullable };
  if (["string", "guid", "datetime", "datetimeoffset", "dateonly", "timeonly", "uri"].includes(lower)) return { type: "string", nullable };
  if (lower.endsWith("[]") || /^(?:list|ilist|icollection|ienumerable|ireadonlylist)<.+>$/.test(lower)) return { type: "array", nullable };
  return { type: "object", nullable };
}

function mapTypeScriptType(raw: string): Pick<CodeProperty, "type" | "nullable" | "optional"> {
  const union = raw.split("|").map((part) => part.trim());
  const nullable = union.includes("null") || union.includes("undefined");
  const core = union.find((part) => part !== "null" && part !== "undefined") ?? "unknown";
  let type: NormalizedType = "unknown";
  if (core === "string" || core === "Date" || core === "URL") type = "string";
  else if (core === "number") type = "number";
  else if (core === "boolean") type = "boolean";
  else if (core.endsWith("[]") || /^Array<.+>$/.test(core)) type = "array";
  else if (/^\{/.test(core) || /^[A-Za-z_$][\w$]*$/.test(core)) type = "object";
  return { type, nullable, optional: false };
}

async function collectFiles(root: string, options: ContractScanOptions): Promise<string[]> {
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const files: string[] = [];
  const walk = async (directory: string): Promise<void> => {
    if (files.length >= maxFiles) return;
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= maxFiles) break;
      if (entry.isDirectory()) {
        if (!IGNORED_DIRECTORIES.has(entry.name)) await walk(path.join(directory, entry.name));
        continue;
      }
      if (!entry.isFile() || !/\.(?:cs|ts|js)$/.test(entry.name) || entry.name.endsWith(".d.ts")) continue;
      files.push(path.join(directory, entry.name));
    }
  };
  await walk(path.resolve(root));
  return files;
}

function extractEndpoints(filePath: string, source: string): CodeEndpoint[] {
  const endpoints: CodeEndpoint[] = [];
  const add = (method: string, rawPath: string, offset: number): void => {
    const normalized = normalizeRoute(rawPath);
    endpoints.push({ method: method.toUpperCase(), rawPath: rawPath.startsWith("/") ? rawPath : `/${rawPath}`, ...normalized, filePath, line: lineAt(source, offset) });
  };

  if (filePath.endsWith(".cs")) {
    const minimal = /\.\s*Map(Get|Post|Put|Delete|Patch)\s*\(\s*["']([^"']+)["']/g;
    for (const match of source.matchAll(minimal)) add(match[1]!, match[2]!, match.index ?? 0);

    const prefixMatch = source.match(/\[Route\(\s*"([^"]+)"/);
    const controllerMatch = source.match(/class\s+([A-Za-z0-9_]+)Controller\b/);
    const prefix = (prefixMatch?.[1] ?? "").replace("[controller]", (controllerMatch?.[1] ?? "").toLowerCase());
    const controller = /\[Http(Get|Post|Put|Delete|Patch)(?:\(\s*"([^"]*)"\s*\))?\]/g;
    for (const match of source.matchAll(controller)) add(match[1]!, [prefix, match[2] ?? ""].filter(Boolean).join("/"), match.index ?? 0);
  } else {
    const route = /\b(?:app|router|hono|fastify)\.(get|post|put|delete|patch)\s*\(\s*["'`]([^"'`]+)["'`]/g;
    for (const match of source.matchAll(route)) add(match[1]!, match[2]!, match.index ?? 0);
  }
  return endpoints;
}

function extractModels(filePath: string, source: string): CodeModel[] {
  const models: CodeModel[] = [];
  if (filePath.endsWith(".cs")) {
    const records = /\b(?:public|internal)\s+(?:sealed\s+)?record\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)/g;
    for (const match of source.matchAll(records)) {
      const properties = new Map<string, CodeProperty>();
      for (const rawParameter of (match[2] ?? "").split(",")) {
        const parameter = rawParameter.trim().match(/([A-Za-z0-9_<>,?\[\]]+)\s+([A-Za-z0-9_]+)(?:\s*=.*)?$/);
        if (!parameter) continue;
        const mapped = mapCSharpType(parameter[1]!);
        properties.set(parameter[2]!.toLowerCase(), { name: parameter[2]!, ...mapped, optional: parameter[0].includes("=") });
      }
      models.push({ name: match[1]!, properties, filePath, line: lineAt(source, match.index ?? 0) });
    }

    const classes = /\b(?:public|internal)\s+(?:sealed\s+|partial\s+)?(?:class|record)\s+([A-Za-z0-9_]+)\s*(?::[^\{]+)?\{([\s\S]*?)\n\s*\}/g;
    for (const match of source.matchAll(classes)) {
      if (models.some((model) => model.name === match[1])) continue;
      const properties = new Map<string, CodeProperty>();
      const propertyPattern = /\bpublic\s+(required\s+)?([A-Za-z0-9_<>,?\[\]]+)\s+([A-Za-z0-9_]+)\s*\{\s*get;/g;
      for (const property of match[2]!.matchAll(propertyPattern)) {
        const mapped = mapCSharpType(property[2]!);
        properties.set(property[3]!.toLowerCase(), { name: property[3]!, ...mapped, optional: !property[1] && mapped.nullable });
      }
      if (properties.size > 0) models.push({ name: match[1]!, properties, filePath, line: lineAt(source, match.index ?? 0) });
    }
  } else {
    const modelsRegex = /\b(?:export\s+)?(?:interface|type)\s+([A-Za-z0-9_]+)\s*(?:=\s*)?\{([\s\S]*?)\n\}/g;
    for (const match of source.matchAll(modelsRegex)) {
      const properties = new Map<string, CodeProperty>();
      for (const rawLine of match[2]!.split(/\r?\n/)) {
        const property = rawLine.trim().replace(/;$/, "").match(/^(?:readonly\s+)?([A-Za-z0-9_]+)(\?)?\s*:\s*(.+)$/);
        if (!property) continue;
        const mapped = mapTypeScriptType(property[3]!);
        properties.set(property[1]!.toLowerCase(), { name: property[1]!, ...mapped, optional: Boolean(property[2]) });
      }
      if (properties.size > 0) models.push({ name: match[1]!, properties, filePath, line: lineAt(source, match.index ?? 0) });
    }
  }
  return models;
}

export async function extractCodeContract(codeRoot: string, options: ContractScanOptions = {}): Promise<{ endpoints: CodeEndpoint[]; models: Map<string, CodeModel> }> {
  const files = await collectFiles(codeRoot, options);
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const endpoints: CodeEndpoint[] = [];
  const models = new Map<string, CodeModel>();
  for (const filePath of files) {
    let buffer: Buffer;
    try {
      buffer = await readFile(filePath);
    } catch {
      continue;
    }
    if (buffer.byteLength > maxBytes) continue;
    const source = buffer.toString("utf8");
    endpoints.push(...extractEndpoints(filePath, source));
    extractModels(filePath, source).forEach((model) => models.set(model.name.toLowerCase(), model));
  }
  return { endpoints, models };
}

function anomaly(specFile: string, code: "OAPI-014" | "OAPI-015", severity: "error" | "warning", message: string, location: XrayAnomaly["location"], evidence: Record<string, string | number | boolean | null>): XrayAnomaly {
  return {
    id: `${code.toLowerCase()}-${message.slice(0, 48)}`,
    code,
    severity,
    unitIndex: 0,
    targetIds: [specFile],
    message,
    evidence: { file: specFile, ...evidence },
    location,
    remediationHint: "Align the OpenAPI contract and implementation together, then rescan."
  };
}

export function compareOpenApiContract(specFile: string, openApiSource: string, endpoints: CodeEndpoint[], models: Map<string, CodeModel>): XrayAnomaly[] {
  const parsed = parseOpenApi(specFile, openApiSource);
  const root = parsed.root;
  const issues: XrayAnomaly[] = [];
  const specRoutes = new Map<string, { method: string; rawPath: string; parameterNames: string[]; location: XrayAnomaly["location"] }>();
  const paths = root.paths && typeof root.paths === "object" && !Array.isArray(root.paths) ? root.paths as Record<string, unknown> : {};
  for (const [routePath, pathItem] of Object.entries(paths)) {
    if (!pathItem || typeof pathItem !== "object" || Array.isArray(pathItem)) continue;
    const normalized = normalizeRoute(routePath);
    for (const method of Object.keys(pathItem)) {
      const upper = method.toUpperCase();
      if (!["GET", "POST", "PUT", "DELETE", "PATCH"].includes(upper)) continue;
      specRoutes.set(`${upper} ${normalized.normalizedPath}`, { method: upper, rawPath: routePath, parameterNames: normalized.parameterNames, location: parsed.location(parsed.findNode(["paths", routePath, method])) });
    }
  }
  const codeRoutes = new Map(endpoints.map((endpoint) => [`${endpoint.method} ${endpoint.normalizedPath}`, endpoint]));
  for (const [key, specRoute] of specRoutes) {
    const implementation = codeRoutes.get(key);
    if (!implementation) {
      issues.push(anomaly(specFile, "OAPI-014", "warning", `OpenAPI defines ${specRoute.method} ${specRoute.rawPath}, but no matching route was found in implementation code.`, specRoute.location, { operation: `${specRoute.method} ${specRoute.rawPath}` }));
      continue;
    }
    if (specRoute.parameterNames.join(",") !== implementation.parameterNames.join(",")) {
      issues.push(anomaly(specFile, "OAPI-014", "error", `Route parameter names differ for ${specRoute.method} ${specRoute.rawPath}: OpenAPI uses {${specRoute.parameterNames.join(", ")}}, implementation uses {${implementation.parameterNames.join(", ")}}.`, specRoute.location, { implementationFile: implementation.filePath, implementationLine: implementation.line }));
    }
  }
  for (const [key, implementation] of codeRoutes) {
    if (!specRoutes.has(key)) issues.push(anomaly(specFile, "OAPI-014", "warning", `Implementation route ${implementation.method} ${implementation.rawPath} is missing from the OpenAPI specification.`, { line: 1, column: 1 }, { implementationFile: implementation.filePath, implementationLine: implementation.line }));
  }

  const schemas = (root.components as Record<string, unknown> | undefined)?.schemas;
  if (schemas && typeof schemas === "object" && !Array.isArray(schemas)) {
    for (const [schemaName, schemaValue] of Object.entries(schemas)) {
      if (!schemaValue || typeof schemaValue !== "object" || Array.isArray(schemaValue)) continue;
      const schema = schemaValue as Record<string, unknown>;
      const codeModel = models.get(schemaName.toLowerCase());
      if (!codeModel || !schema.properties || typeof schema.properties !== "object" || Array.isArray(schema.properties)) continue;
      const required = new Set(Array.isArray(schema.required) ? schema.required.filter((value): value is string => typeof value === "string") : []);
      for (const [propertyName, propertyValue] of Object.entries(schema.properties as Record<string, unknown>)) {
        if (!propertyValue || typeof propertyValue !== "object" || Array.isArray(propertyValue)) continue;
        const property = propertyValue as Record<string, unknown>;
        const codeProperty = codeModel.properties.get(propertyName.toLowerCase());
        const location = parsed.location(parsed.findNode(["components", "schemas", schemaName, "properties", propertyName]));
        if (!codeProperty) {
          issues.push(anomaly(specFile, "OAPI-015", "error", `Schema property ${schemaName}.${propertyName} is missing from ${codeModel.name}.`, location, { implementationFile: codeModel.filePath, implementationLine: codeModel.line }));
          continue;
        }
        const rawTypes = Array.isArray(property.type) ? property.type : typeof property.type === "string" ? [property.type] : [];
        const specType = (rawTypes.find((value) => value !== "null") ?? "unknown") as NormalizedType;
        const compatible = specType === "unknown" || codeProperty.type === "unknown" || specType === codeProperty.type || (specType === "integer" && codeProperty.type === "number");
        if (!compatible) issues.push(anomaly(specFile, "OAPI-015", "error", `Type drift on ${schemaName}.${propertyName}: OpenAPI is ${specType}, implementation is ${codeProperty.type}.`, location, { implementationFile: codeModel.filePath }));
        if (codeProperty.optional === required.has(propertyName)) issues.push(anomaly(specFile, "OAPI-015", "warning", `Requiredness drift on ${schemaName}.${propertyName}: OpenAPI required=${required.has(propertyName)}, implementation optional=${codeProperty.optional}.`, location, { implementationFile: codeModel.filePath }));
        const specNullable = rawTypes.includes("null");
        if (codeProperty.nullable !== specNullable) issues.push(anomaly(specFile, "OAPI-015", "warning", `Nullability drift on ${schemaName}.${propertyName}: OpenAPI nullable=${specNullable}, implementation nullable=${codeProperty.nullable}.`, location, { implementationFile: codeModel.filePath }));
      }
    }
  }
  return issues;
}

export async function checkOpenApiContract(specFile: string, codeRoot: string, options: ContractScanOptions = {}): Promise<XrayAnomaly[]> {
  const source = await readFile(path.resolve(specFile), "utf8");
  const contract = await extractCodeContract(codeRoot, options);
  return compareOpenApiContract(path.resolve(specFile), source, contract.endpoints, contract.models);
}
