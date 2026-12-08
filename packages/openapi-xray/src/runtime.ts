import { readFile } from "node:fs/promises";
import path from "node:path";
import type { XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { parseOpenApi } from "./parser.js";
import { HTTP_METHODS } from "./types.js";

export interface RuntimeProbeOptions {
  safeMethodsOnly?: boolean;
  authHeader?: string;
  timeoutMs?: number;
  maxRequests?: number;
  maxResponseBytes?: number;
}

export interface RuntimeProbeResult {
  endpoint: string;
  status: number;
  latencyMs: number;
  passed: boolean;
}

export interface RuntimeProbeReport {
  baseUrl: string;
  results: RuntimeProbeResult[];
  issues: XrayAnomaly[];
}

function isLoopbackBase(baseUrl: string): boolean {
  const url = new URL(baseUrl);
  return ["http:", "https:"].includes(url.protocol) && ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
}

function sample(schema: any, schemas: Record<string, unknown>, depth = 0): unknown {
  if (!schema || depth > 5) return null;
  if (schema.example !== undefined) return schema.example;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];
  if (typeof schema.$ref === "string" && schema.$ref.startsWith("#/components/schemas/")) {
    const name = schema.$ref.split("/").at(-1)!;
    return sample(schemas[name], schemas, depth + 1);
  }
  const type = Array.isArray(schema.type) ? schema.type.find((value: string) => value !== "null") : schema.type;
  if (type === "string") return schema.format === "uuid" ? "00000000-0000-0000-0000-000000000001" : schema.format === "email" ? "probe@example.test" : "sample";
  if (type === "integer") return typeof schema.minimum === "number" ? schema.minimum : 1;
  if (type === "number") return typeof schema.minimum === "number" ? schema.minimum : 1.5;
  if (type === "boolean") return true;
  if (type === "array") return schema.items ? [sample(schema.items, schemas, depth + 1)] : [];
  if (type === "object") {
    const output: Record<string, unknown> = {};
    Object.entries(schema.properties ?? {}).forEach(([key, value]) => { output[key] = sample(value, schemas, depth + 1); });
    return output;
  }
  return null;
}

async function readResponseText(response: Response, maxBytes: number): Promise<string> {
  const declaredLength = Number(response.headers.get("content-length") ?? 0);
  if (declaredLength > maxBytes) throw new Error(`response body exceeds the ${maxBytes}-byte limit`);
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`response body exceeds the ${maxBytes}-byte limit`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8");
}

function validate(value: unknown, schema: any, schemas: Record<string, unknown>, trail = "$", depth = 0): string[] {
  if (!schema || depth > 8) return [];
  if (typeof schema.$ref === "string" && schema.$ref.startsWith("#/components/schemas/")) return validate(value, schemas[schema.$ref.split("/").at(-1)!], schemas, trail, depth + 1);
  const types = Array.isArray(schema.type) ? schema.type : typeof schema.type === "string" ? [schema.type] : [];
  if (value === null) return types.length === 0 || types.includes("null") ? [] : [`${trail}: expected ${types.join("|")}, got null`];
  const type = types.find((entry: string) => entry !== "null");
  if (type === "object" && value && typeof value === "object" && !Array.isArray(value)) {
    const errors: string[] = [];
    for (const required of schema.required ?? []) if (!(required in value)) errors.push(`${trail}.${required}: required property is missing`);
    for (const [key, child] of Object.entries(schema.properties ?? {})) if (key in (value as Record<string, unknown>)) errors.push(...validate((value as Record<string, unknown>)[key], child, schemas, `${trail}.${key}`, depth + 1));
    return errors;
  }
  if (type === "array") return Array.isArray(value) && schema.items ? value.flatMap((item, index) => validate(item, schema.items, schemas, `${trail}[${index}]`, depth + 1)) : Array.isArray(value) ? [] : [`${trail}: expected array, got ${typeof value}`];
  if (type === "integer" && (!Number.isInteger(value))) return [`${trail}: expected integer`];
  if (type === "number" && typeof value !== "number") return [`${trail}: expected number`];
  if (type === "string" && typeof value !== "string") return [`${trail}: expected string`];
  if (type === "boolean" && typeof value !== "boolean") return [`${trail}: expected boolean`];
  return [];
}

export async function probeOpenApiSource(filePath: string, source: string, baseUrl: string, options: RuntimeProbeOptions = {}): Promise<RuntimeProbeReport> {
  if (!isLoopbackBase(baseUrl)) throw new Error("Runtime probes are restricted to localhost, 127.0.0.1, or ::1 base URLs.");
  const parsed = parseOpenApi(filePath, source);
  const root = parsed.root;
  const components = root.components && typeof root.components === "object" && !Array.isArray(root.components)
    ? root.components as Record<string, unknown>
    : {};
  const schemas: Record<string, unknown> = components.schemas && typeof components.schemas === "object" && !Array.isArray(components.schemas)
    ? components.schemas as Record<string, unknown>
    : {};
  const paths = root.paths && typeof root.paths === "object" && !Array.isArray(root.paths) ? root.paths as Record<string, unknown> : {};
  const safeOnly = options.safeMethodsOnly ?? true;
  const maxRequests = options.maxRequests ?? 50;
  const timeoutMs = options.timeoutMs ?? 5000;
  const maxResponseBytes = options.maxResponseBytes ?? 1024 * 1024;
  const cleanBase = baseUrl.replace(/\/$/, "");
  const results: RuntimeProbeResult[] = [];
  const issues: XrayAnomaly[] = [];
  let requestCount = 0;

  const addIssue = (severity: "error" | "warning", message: string, route: string, location: XrayAnomaly["location"]): void => {
    issues.push({ id: `oapi-016-${route}-${message.slice(0, 32)}`, code: "OAPI-016", severity, unitIndex: 0, targetIds: [filePath], message, evidence: { file: filePath, endpoint: route }, location, remediationHint: "Align the implementation response and the OpenAPI operation, then rerun the probe." });
  };

  for (const [routePath, pathItem] of Object.entries(paths)) {
    if (requestCount >= maxRequests) break;
    if (!pathItem || typeof pathItem !== "object" || Array.isArray(pathItem)) continue;
    const item = pathItem as Record<string, any>;
    for (const [method, operation] of Object.entries(item)) {
      if (requestCount >= maxRequests) break;
      const upper = method.toUpperCase();
      if (!HTTP_METHODS.has(method.toLowerCase()) || !operation || typeof operation !== "object" || (safeOnly && upper !== "GET")) continue;
      requestCount += 1;
      const op = operation as Record<string, any>;
      const allParameters = [...(Array.isArray(item.parameters) ? item.parameters : []), ...(Array.isArray(op.parameters) ? op.parameters : [])];
      const resolvedPath = routePath.replace(/\{([^}]+)\}/g, (_match, name: string) => {
        const parameter = allParameters.find((entry) => entry?.in === "path" && entry?.name === name);
        return encodeURIComponent(String(sample(parameter?.schema ?? { type: "integer" }, schemas) ?? "1"));
      });
      const query = allParameters.filter((parameter) => parameter?.in === "query" && parameter?.required).map((parameter) => `${encodeURIComponent(parameter.name)}=${encodeURIComponent(String(sample(parameter.schema ?? { type: "string" }, schemas) ?? "sample"))}`);
      const url = `${cleanBase}${resolvedPath}${query.length ? `?${query.join("&")}` : ""}`;
      const headers: Record<string, string> = { accept: "application/json" };
      if (options.authHeader) headers.authorization = options.authHeader;
      const requestSchema = op.requestBody?.content?.["application/json"]?.schema;
      let body: string | undefined;
      if (requestSchema && upper !== "GET") {
        headers["content-type"] = "application/json";
        body = JSON.stringify(sample(requestSchema, schemas));
      }
      const location = parsed.location(parsed.findNode(["paths", routePath, method]));
      const started = performance.now();
      try {
        const response = await fetch(url, { method: upper, headers, body, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
        const latencyMs = Math.round(performance.now() - started);
        const endpoint = `${upper} ${resolvedPath}`;
        const defined = Object.keys(op.responses ?? {});
        const status = String(response.status);
        let passed = true;
        if (response.status >= 500) {
          passed = false;
          addIssue("error", `${endpoint} returned HTTP ${response.status}.`, endpoint, location);
        } else if (defined.length > 0 && !defined.includes(status) && !defined.includes("default")) {
          passed = false;
          addIssue("warning", `${endpoint} returned undocumented HTTP ${response.status}; declared statuses are ${defined.join(", ")}.`, endpoint, location);
        }
        const responseSchema = op.responses?.[status]?.content?.["application/json"]?.schema ?? op.responses?.default?.content?.["application/json"]?.schema;
        if (responseSchema && response.headers.get("content-type")?.includes("json")) {
          const payload = JSON.parse(await readResponseText(response, maxResponseBytes)) as unknown;
          const errors = validate(payload, responseSchema, schemas);
          for (const error of errors) {
            passed = false;
            addIssue("error", `${endpoint} response does not satisfy the OpenAPI schema: ${error}.`, endpoint, location);
          }
        } else {
          await response.body?.cancel();
        }
        results.push({ endpoint, status: response.status, latencyMs, passed });
      } catch (error: unknown) {
        const endpoint = `${upper} ${resolvedPath}`;
        addIssue("error", `${endpoint} probe failed: ${error instanceof Error ? error.message : String(error)}.`, endpoint, location);
        results.push({ endpoint, status: 0, latencyMs: Math.round(performance.now() - started), passed: false });
      }
    }
  }
  return { baseUrl: cleanBase, results, issues };
}

export async function probeOpenApiFile(specFile: string, baseUrl: string, options: RuntimeProbeOptions = {}): Promise<RuntimeProbeReport> {
  const absoluteSpec = path.resolve(specFile);
  return probeOpenApiSource(absoluteSpec, await readFile(absoluteSpec, "utf8"), baseUrl, options);
}
