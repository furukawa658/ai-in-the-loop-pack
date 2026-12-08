import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { stringify } from "yaml";
import { parseOpenApi } from "./parser.js";

export interface OpenApiSliceResult {
  yaml: string;
  includedPaths: string[];
  includedComponents: Record<string, string[]>;
  reductionRatio: number;
}

function collectComponentRefs(value: unknown, output: Set<string>): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    value.forEach((item) => collectComponentRefs(item, output));
    return;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.$ref === "string" && record.$ref.startsWith("#/components/")) output.add(record.$ref);
  Object.values(record).forEach((child) => collectComponentRefs(child, output));
}

export function sliceOpenApiSource(filePath: string, source: string, pathPrefixes: string[]): OpenApiSliceResult {
  const root = parseOpenApi(filePath, source).root;
  const sourcePaths = root.paths && typeof root.paths === "object" && !Array.isArray(root.paths) ? root.paths as Record<string, unknown> : {};
  const includedPaths = Object.keys(sourcePaths).filter((route) => pathPrefixes.some((prefix) => route === prefix || route.startsWith(prefix)));
  const paths: Record<string, unknown> = {};
  includedPaths.forEach((route) => { paths[route] = sourcePaths[route]; });

  const componentRefs = new Set<string>();
  collectComponentRefs(paths, componentRefs);
  const sourceComponents = root.components && typeof root.components === "object" && !Array.isArray(root.components) ? root.components as Record<string, unknown> : {};
  const includedComponents: Record<string, string[]> = {};
  const components: Record<string, Record<string, unknown>> = {};
  const queue = [...componentRefs];
  while (queue.length > 0) {
    const reference = queue.shift()!;
    const match = reference.match(/^#\/components\/([^/]+)\/([^/]+)$/);
    if (!match) continue;
    const sectionName = match[1]!;
    const componentName = match[2]!;
    if (includedComponents[sectionName]?.includes(componentName)) continue;
    const section = sourceComponents[sectionName];
    if (!section || typeof section !== "object" || Array.isArray(section) || !(componentName in section)) continue;
    components[sectionName] ??= {};
    components[sectionName]![componentName] = (section as Record<string, unknown>)[componentName];
    includedComponents[sectionName] ??= [];
    includedComponents[sectionName]!.push(componentName);
    const nested = new Set<string>();
    collectComponentRefs((section as Record<string, unknown>)[componentName], nested);
    queue.push(...nested);
  }
  if (sourceComponents.securitySchemes) components.securitySchemes = sourceComponents.securitySchemes as Record<string, unknown>;

  const sliced: Record<string, unknown> = {
    openapi: root.openapi ?? "3.1.0",
    info: root.info ?? { title: "OPENAPI-X-RAY context slice", version: "1.0.0" },
    paths
  };
  if (root.servers) sliced.servers = root.servers;
  if (root.security) sliced.security = root.security;
  if (Object.keys(components).length > 0) sliced.components = components;
  const yaml = stringify(sliced, { lineWidth: 0 });
  return {
    yaml,
    includedPaths,
    includedComponents,
    reductionRatio: source.length === 0 ? 0 : Math.max(0, Math.round((1 - yaml.length / source.length) * 100))
  };
}

export async function sliceOpenApiFile(specFile: string, prefixes: string[], outputFile?: string): Promise<OpenApiSliceResult> {
  const absoluteSpec = path.resolve(specFile);
  const source = await readFile(absoluteSpec, "utf8");
  const result = sliceOpenApiSource(absoluteSpec, source, prefixes);
  if (outputFile) await writeFile(path.resolve(outputFile), result.yaml, "utf8");
  return result;
}
