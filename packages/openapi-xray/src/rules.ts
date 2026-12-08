import type { Node, Pair } from "yaml";
import type { XraySeverity } from "@ai-in-the-loop/xray-core";
import type { OpenApiIssue, OpenApiTextEdit, ParsedOpenApi } from "./types.js";
import { HTTP_METHODS } from "./types.js";

function jsonPointer(path: string[]): string {
  return `$${path.map((part) => /^[A-Za-z_$][\w$]*$/.test(part) ? `.${part}` : `['${part.replaceAll("'", "\\'")}']`).join("")}`;
}

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function editForPair(source: string, pair: Pair | null, newText: string, description: string, parsed: ParsedOpenApi): OpenApiTextEdit | undefined {
  if (!pair) return undefined;
  const range = parsed.range(pair);
  const original = source.slice(range.start, range.end);
  if (!original.trim()) return undefined;
  return { ...range, newText, description };
}

function nodeFix(parsed: ParsedOpenApi, path: string[], text: string, description: string): OpenApiTextEdit | undefined {
  const node = parsed.findNode(path);
  if (!node || node === null) return undefined;
  return { ...parsed.range(node), newText: text, description };
}

function lineIndent(source: string, offset: number): string {
  const lineStart = source.lastIndexOf("\n", Math.max(0, offset - 1)) + 1;
  return source.slice(lineStart, offset).match(/^\s*/)?.[0] ?? "";
}

function operationId(method: string, routePath: string): string {
  const segments = routePath.split("/").filter(Boolean).map((segment) => {
    const parameter = segment.match(/^\{(.+)\}$/)?.[1];
    const text = parameter ? `By ${parameter}` : segment;
    return text.replace(/[^A-Za-z0-9]+/g, " ").trim().split(/\s+/).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("");
  });
  return `${method.toLowerCase()}${segments.join("")}` || method.toLowerCase();
}

function levenshtein(left: string, right: string): number {
  const rows = Array.from({ length: left.length + 1 }, (_, index) => Array.from({ length: right.length + 1 }, (_column, column) => index === 0 ? column : 0));
  for (let row = 1; row <= left.length; row += 1) rows[row]![0] = row;
  for (let row = 1; row <= left.length; row += 1) {
    for (let column = 1; column <= right.length; column += 1) {
      rows[row]![column] = left[row - 1] === right[column - 1]
        ? rows[row - 1]![column - 1]!
        : 1 + Math.min(rows[row - 1]![column]!, rows[row]![column - 1]!, rows[row - 1]![column - 1]!);
    }
  }
  return rows[left.length]![right.length]!;
}

function ignoredRules(source: string): Map<number, Set<string>> {
  const result = new Map<number, Set<string>>();
  source.split(/\r?\n/).forEach((line, lineIndex) => {
    const matches = [...line.matchAll(/openapi-xray:ignore\s+(OAPI-[0-9A-Z-]+)/g)];
    if (matches.length === 0) return;
    const target = line.trimStart().startsWith("#") ? lineIndex + 1 : lineIndex;
    result.set(target, new Set(matches.map((match) => match[1]!)));
  });
  return result;
}

export function evaluateOpenApiRules(parsed: ParsedOpenApi): OpenApiIssue[] {
  const issues: OpenApiIssue[] = [];
  const source = parsed.source;
  const ignored = ignoredRules(source);
  const isJson = source.trimStart().startsWith("{");
  const root = parsed.root;

  const push = (code: string, severity: XraySeverity, message: string, node: Node | Pair | null, path: string[], evidence: Record<string, any> = {}, fix?: OpenApiTextEdit): void => {
    const location = parsed.location(node);
    if (ignored.get((location?.line ?? 1) - 1)?.has(code)) return;
    issues.push({
      path,
      fix,
      anomaly: {
        id: `openapi-${code.toLowerCase()}-${path.join("-") || "root"}`,
        code,
        severity,
        unitIndex: 0,
        targetIds: [parsed.filePath],
        message,
        evidence: { file: parsed.filePath, path: jsonPointer(path), ...evidence },
        location,
        remediationHint: fix ? `Apply the bounded OPENAPI-X-RAY edit: ${fix.description}` : undefined
      }
    });
  };

  const versionPair = parsed.findPair(["openapi"]);
  const version = String(root.openapi ?? "missing");
  if (!/^3\.1(?:\.|$)/.test(version)) {
    const replacement = isJson ? '"openapi": "3.1.0"' : "openapi: 3.1.0";
    push("OAPI-000", "error", `OpenAPI version is "${version}"; expected 3.1.x.`, versionPair, ["openapi"], { actualVersion: version }, editForPair(source, versionPair, replacement, "upgrade the OpenAPI version declaration to 3.1.0", parsed));
  }

  const schemas = isRecord(root.components) && isRecord(root.components.schemas) ? root.components.schemas : {};
  const responses = isRecord(root.components) && isRecord(root.components.responses) ? root.components.responses : {};
  const parameters = isRecord(root.components) && isRecord(root.components.parameters) ? root.components.parameters : {};
  const requestBodies = isRecord(root.components) && isRecord(root.components.requestBodies) ? root.components.requestBodies : {};
  const available = new Set(Object.keys(schemas));
  const graph = new Map<string, Set<string>>();
  const visitedSchemaObjects = new WeakSet<object>();

  const walkSchema = (schema: unknown, path: string[], owner?: string): void => {
    if (!isRecord(schema) || visitedSchemaObjects.has(schema)) return;
    visitedSchemaObjects.add(schema);
    const node = parsed.findNode(path);

    if (typeof schema.$ref === "string") {
      const reference = schema.$ref;
      const localMatch = reference.match(/^#\/components\/(schemas|responses|parameters|requestBodies)\/([^/]+)$/);
      if (localMatch) {
        const section = localMatch[1]!;
        const name = localMatch[2]!;
        const registry = section === "schemas" ? schemas : section === "responses" ? responses : section === "parameters" ? parameters : requestBodies;
        if (section === "schemas" && owner) {
          if (!graph.has(owner)) graph.set(owner, new Set());
          graph.get(owner)!.add(name);
        }
        if (!(name in registry)) {
          const candidates = Object.keys(registry).sort((left, right) => levenshtein(name, left) - levenshtein(name, right));
          const best = candidates[0] && levenshtein(name, candidates[0]) <= 3 ? candidates[0] : undefined;
          const refPath = [...path, "$ref"];
          const replacement = best ? `${isJson ? '"$ref"' : "$ref"}: ${isJson ? `"#/components/${section}/${best}"` : `#/components/${section}/${best}`}` : undefined;
          push("OAPI-002", "error", `Unresolved local $ref "${reference}"${best ? `; closest component is "${best}"` : ""}.`, parsed.findPair(refPath) ?? node, refPath, { reference, closestMatch: best ?? null }, best ? editForPair(source, parsed.findPair(refPath), replacement!, `repair the local $ref to #/components/${section}/${best}`, parsed) : undefined);
        }
      }
      return;
    }

    const typeValues = Array.isArray(schema.type) ? schema.type : typeof schema.type === "string" ? [schema.type] : [];
    const primaryType = typeValues.find((value) => value !== "null");
    if (primaryType === "string" && (schema.minimum !== undefined || schema.maximum !== undefined)) {
      const keyword = schema.minimum !== undefined ? "minimum" : "maximum";
      push("OAPI-003", "error", `Numeric keyword "${keyword}" is applied to a string schema.`, parsed.findPair([...path, keyword]), [...path, keyword], { keyword, primaryType });
    }
    if ((primaryType === "integer" || primaryType === "number") && (schema.minLength !== undefined || schema.maxLength !== undefined)) {
      const keyword = schema.minLength !== undefined ? "minLength" : "maxLength";
      push("OAPI-003", "error", `String length keyword "${keyword}" is applied to a ${primaryType} schema.`, parsed.findPair([...path, keyword]), [...path, keyword], { keyword, primaryType });
    }

    if (schema.nullable === true) {
      const nullablePair = parsed.findPair([...path, "nullable"]);
      const typePair = parsed.findPair([...path, "type"]);
      let fix: OpenApiTextEdit | undefined;
      const nullableType = typeof schema.type === "string" ? schema.type : "string";
      if (nullablePair && typePair) {
        const nullableRange = parsed.range(nullablePair);
        const typeRange = parsed.range(typePair);
        const start = Math.min(typeRange.start, nullableRange.start);
        const end = Math.max(typeRange.end, nullableRange.end);
        const first = typeRange.start < nullableRange.start ? typeRange : nullableRange;
        const second = first === typeRange ? nullableRange : typeRange;
        if (/^\s*$/.test(source.slice(first.end, second.start))) {
          const typeText = isJson ? `"type": ["${nullableType}", "null"]` : `type: [${nullableType}, 'null']`;
          fix = { start, end, newText: typeText, description: "replace nullable with a JSON Schema 2020-12 type array" };
        }
      }
      push("OAPI-004", "error", "nullable: true is OpenAPI 3.0 syntax and is not valid for the OpenAPI 3.1 contract policy.", nullablePair, [...path, "nullable"], { primaryType: nullableType }, fix);
    }
    for (const keyword of ["exclusiveMinimum", "exclusiveMaximum"] as const) {
      if (typeof schema[keyword] === "boolean") {
        const pair = parsed.findPair([...path, keyword]);
        const baseKey = keyword === "exclusiveMinimum" ? "minimum" : "maximum";
        const base = schema[baseKey];
        const replacement = typeof base === "number" ? `${isJson ? `"${keyword}"` : keyword}: ${base}` : undefined;
        push("OAPI-004", "error", `"${keyword}" must be numeric in OpenAPI 3.1, not boolean.`, pair, [...path, keyword], { keyword, baseValue: base }, replacement ? editForPair(source, pair, replacement, `replace boolean ${keyword} with its numeric bound`, parsed) : undefined);
      }
    }

    if (Array.isArray(schema.required) && isRecord(schema.properties)) {
      schema.required.forEach((name: unknown, index: number) => {
        if (typeof name === "string" && !(name in schema.properties)) {
          const itemNode = parsed.findNode([...path, "required", String(index)]) ?? parsed.findNode([...path, "required"]);
          push("OAPI-005", "error", `Required property "${name}" is missing from properties.`, itemNode, [...path, "required", String(index)], { property: name });
        }
      });
    }

    if (primaryType === "object" && isRecord(schema.properties) && schema.additionalProperties === undefined) {
      push("OAPI-010", "info", "Object schema omits additionalProperties; strict contracts should state whether extra fields are accepted.", node, path, { objectPropertyCount: Object.keys(schema.properties).length });
    }

    if (schema.example !== undefined && primaryType) {
      const example = schema.example;
      const mismatch = ((primaryType === "integer" || primaryType === "number") && typeof example === "string" && !Number.isNaN(Number(example)))
        || (primaryType === "boolean" && typeof example === "string" && /^(true|false)$/i.test(example));
      if (mismatch) {
        const pair = parsed.findPair([...path, "example"]);
        const cast = primaryType === "boolean" ? String(example).toLowerCase() === "true" : primaryType === "integer" ? Number.parseInt(example as string, 10) : Number(example);
        push("OAPI-011", "warning", `Example "${String(example)}" has a different type from schema type "${primaryType}".`, pair, [...path, "example"], { actualType: typeof example, expectedType: primaryType }, editForPair(source, pair, `${isJson ? '"example"' : "example"}: ${JSON.stringify(cast)}`, `cast the example to ${primaryType}`, parsed));
      }
    }

    if (isRecord(schema.properties)) Object.entries(schema.properties).forEach(([name, child]) => walkSchema(child, [...path, "properties", name], owner));
    if (schema.items) walkSchema(schema.items, [...path, "items"], owner);
    for (const combinator of ["allOf", "oneOf", "anyOf"] as const) {
      if (Array.isArray(schema[combinator])) schema[combinator].forEach((child: unknown, index: number) => walkSchema(child, [...path, combinator, String(index)], owner));
    }
  };

  Object.entries(schemas).forEach(([name, schema]) => walkSchema(schema, ["components", "schemas", name], name));

  const visited = new Set<string>();
  const visiting = new Set<string>();
  const detectCycle = (current: string, trail: string[]): void => {
    visiting.add(current);
    for (const next of graph.get(current) ?? []) {
      if (visiting.has(next)) {
        push("OAPI-012", "warning", `Circular local $ref chain: ${[...trail, next].join(" -> ")}.`, parsed.findNode(["components", "schemas", current]), ["components", "schemas", current], { chain: [...trail, next] });
      } else if (!visited.has(next) && available.has(next)) {
        detectCycle(next, [...trail, next]);
      }
    }
    visiting.delete(current);
    visited.add(current);
  };
  available.forEach((name) => { if (!visited.has(name)) detectCycle(name, [name]); });

  const paths = isRecord(root.paths) ? root.paths : {};
  const operationIds = new Map<string, string>();
  const securitySchemes = isRecord(root.components) && isRecord(root.components.securitySchemes) ? root.components.securitySchemes : {};
  const rootSecurity = Array.isArray(root.security) && root.security.length > 0;
  for (const [routePath, pathValue] of Object.entries(paths)) {
    if (!isRecord(pathValue)) continue;
    const templateParameters = [...routePath.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]!);
    const pathParameters = Array.isArray(pathValue.parameters) ? pathValue.parameters : [];
    for (const [method, operationValue] of Object.entries(pathValue)) {
      if (!HTTP_METHODS.has(method.toLowerCase()) || !isRecord(operationValue)) continue;
      const pathSegments = ["paths", routePath, method];
      const operationNode = parsed.findNode(pathSegments);
      const operationLocation = `${method.toUpperCase()} ${routePath}`;
      const generatedId = operationId(method, routePath);
      const opId = typeof operationValue.operationId === "string" ? operationValue.operationId : "";
      if (!opId) {
        const operationRange = parsed.range(operationNode);
        const insertAt = source.lastIndexOf("\n", Math.max(0, operationRange.start - 1)) + 1;
        const indent = lineIndent(source, operationRange.start);
        const fix = isJson || operationRange.start === 0
          ? undefined
          : { start: insertAt, end: insertAt, newText: `${indent}operationId: ${generatedId}\n`, description: `insert operationId ${generatedId}` };
        push("OAPI-001", "error", `Missing operationId on ${operationLocation}.`, operationNode, [...pathSegments, "operationId"], { operation: operationLocation, generatedId }, fix);
      } else if (operationIds.has(opId)) {
        const pair = parsed.findPair([...pathSegments, "operationId"]);
        push("OAPI-001", "error", `Duplicate operationId "${opId}"; first used by ${operationIds.get(opId)}.`, pair, [...pathSegments, "operationId"], { operationId: opId, firstOperation: operationIds.get(opId) }, editForPair(source, pair, `${isJson ? '"operationId"' : "operationId"}: ${isJson ? `"${generatedId}"` : generatedId}`, `rename duplicate operationId to ${generatedId}`, parsed));
      } else {
        operationIds.set(opId, operationLocation);
      }

      const operationParameters = Array.isArray(operationValue.parameters) ? operationValue.parameters : [];
      const allParameters = [...pathParameters, ...operationParameters];
      for (const name of templateParameters) {
        const match = allParameters.find((parameter) => isRecord(parameter) && parameter.in === "path" && parameter.name === name);
        if (!isRecord(match) || match.required !== true) {
          push("OAPI-006", "error", `Path parameter "{${name}}" must be declared with in: path and required: true.`, operationNode, [...pathSegments, "parameters"], { parameter: name, declared: Boolean(match), required: match?.required === true });
        }
      }

      const operationResponses = isRecord(operationValue.responses) ? operationValue.responses : {};
      if (!Object.keys(operationResponses).some((code) => code === "default" || code.startsWith("4") || code.startsWith("5"))) {
        push("OAPI-007", "warning", `${operationLocation} has no 4xx, 5xx, or default response.`, parsed.findNode([...pathSegments, "responses"]) ?? operationNode, [...pathSegments, "responses"], { responseCodes: Object.keys(operationResponses) });
      }

      if (Object.keys(securitySchemes).length > 0 && !rootSecurity && !Array.isArray(operationValue.security)) {
        push("OAPI-008", "warning", `${operationLocation} does not apply security; use security: [] only when the operation is intentionally public.`, operationNode, [...pathSegments, "security"], { availableSchemes: Object.keys(securitySchemes) });
      }

      if (isRecord(operationValue.requestBody) && isRecord(operationValue.requestBody.content)) {
        Object.entries(operationValue.requestBody.content).forEach(([mediaType, media]) => {
          if (isRecord(media) && media.schema) walkSchema(media.schema, [...pathSegments, "requestBody", "content", mediaType, "schema"]);
        });
      }
      Object.entries(operationResponses).forEach(([status, response]) => {
        if (isRecord(response) && isRecord(response.content)) Object.entries(response.content).forEach(([mediaType, media]) => {
          if (isRecord(media) && media.schema) walkSchema(media.schema, [...pathSegments, "responses", status, "content", mediaType, "schema"]);
        });
      });
    }
  }

  return issues;
}
