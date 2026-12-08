import { createHash, randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { ArtifactUnit, ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { parseOpenApi } from "./parser.js";
import { evaluateOpenApiRules } from "./rules.js";
import type { OpenApiScanInternals, OpenApiScanOptions } from "./types.js";

const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;

function parseFailure(filePath: string, message: string): XrayAnomaly {
  return {
    id: `openapi-oapi-000-parse-${filePath}`,
    code: "OAPI-000",
    severity: "error",
    unitIndex: 0,
    targetIds: [filePath],
    message: `OpenAPI document could not be parsed: ${message}`,
    evidence: { file: filePath, parseError: message },
    location: { line: 1, column: 1 },
    remediationHint: "Correct the YAML or JSON syntax, then rescan."
  };
}

function unit(filePath: string, root: Record<string, unknown>): ArtifactUnit {
  const paths = root.paths && typeof root.paths === "object" && !Array.isArray(root.paths) ? root.paths as Record<string, unknown> : {};
  const schemas = (root.components as Record<string, unknown> | undefined)?.schemas;
  const schemaCount = schemas && typeof schemas === "object" ? Object.keys(schemas).length : 0;
  return {
    index: 0,
    name: path.basename(filePath),
    hidden: false,
    sourcePath: filePath,
    shapes: [{
      id: "openapi-document-0",
      name: "OpenAPI document",
      kind: "other",
      unitIndex: 0,
      box: { x: 0, y: 0, w: 1, h: 1 },
      metrics: { endpointCount: Object.keys(paths).length, schemaCount }
    }]
  };
}

export function scanOpenApiContent(filePath: string, source: string): { result: ScanResult; internals: OpenApiScanInternals } {
  const absolutePath = path.resolve(filePath);
  let root: Record<string, unknown> = {};
  let anomalies: XrayAnomaly[] = [];
  let internalIssues: OpenApiScanInternals["issues"] = [];
  try {
    const parsed = parseOpenApi(absolutePath, source);
    root = parsed.root;
    internalIssues = evaluateOpenApiRules(parsed);
    anomalies = internalIssues.map((issue) => issue.anomaly);
  } catch (error: unknown) {
    anomalies = [parseFailure(absolutePath, error instanceof Error ? error.message : String(error))];
  }
  const result: ScanResult = {
    schemaVersion: "1.0.0",
    scanId: randomUUID(),
    domain: "openapi",
    provider: "OPENAPI-X-RAY",
    targetPath: absolutePath,
    targetHash: createHash("sha256").update(source).digest("hex"),
    scannedAt: new Date().toISOString(),
    summary: {
      targetCount: 1,
      errorCount: anomalies.filter((item) => item.severity === "error").length,
      warningCount: anomalies.filter((item) => item.severity === "warning").length,
      infoCount: anomalies.filter((item) => item.severity === "info").length
    },
    units: [unit(absolutePath, root)],
    anomalies
  };
  return { result, internals: { issues: internalIssues, source } };
}

export async function scanOpenApi(filePath: string, options: OpenApiScanOptions = {}): Promise<ScanResult> {
  const absolutePath = path.resolve(filePath);
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const metadata = await stat(absolutePath);
  if (metadata.size > maxBytes) throw new Error(`OpenAPI file size ${metadata.size} exceeds the ${maxBytes}-byte limit: ${absolutePath}`);
  const source = await readFile(absolutePath, "utf8");
  return scanOpenApiContent(absolutePath, source).result;
}
