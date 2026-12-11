import path from "node:path";
import type { BlazorGraph, BlazorGraphNode, BlazorImpactResult } from "./model.js";
import { parseRazorFile } from "./parser.js";

export function buildBlazorGraph(rootPath: string, files: Array<{ filePath: string; source: string; codeBehindSource?: string }>): BlazorGraph {
  const nodes: BlazorGraphNode[] = [];
  for (const file of files) {
    if (!file.filePath.toLowerCase().endsWith(".razor")) continue;
    const parsed = parseRazorFile(file.filePath, file.source, `${file.filePath}.cs`, file.codeBehindSource);
    const name = path.basename(file.filePath, ".razor");
    nodes.push({
      id: name,
      filePath: file.filePath,
      name,
      routes: parsed.routes,
      renderMode: parsed.renderMode,
      injects: parsed.injects.map((item) => item.type),
      implements: parsed.implementsList,
      children: parsed.childComponents,
      cascadingValues: parsed.cascadingValues,
      cascadingParameters: parsed.cascadingParameters
    });
  }
  const byName = new Map(nodes.map((node) => [node.name.toLowerCase(), node]));
  const edges: BlazorGraph["edges"] = [];
  for (const node of nodes) {
    for (const child of node.children) {
      const target = byName.get(child.toLowerCase());
      if (target) edges.push({ from: node.id, to: target.id, kind: "component" });
    }
  }
  return { schemaVersion: "1.0.0", rootPath: path.resolve(rootPath), nodes, edges };
}

export function analyzeBlazorImpact(graph: BlazorGraph, target: string): BlazorImpactResult {
  const normalized = target.replace(/\.razor$/i, "").toLowerCase();
  const node = graph.nodes.find((item) => item.id.toLowerCase() === normalized || item.name.toLowerCase() === normalized);
  if (!node) throw new Error(`Blazor component not found in topology: ${target}`);
  const directParents = graph.edges.filter((edge) => edge.kind === "component" && edge.to === node.id).map((edge) => edge.from);
  const affected = new Set<string>([node.id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const edge of graph.edges) {
      if (edge.kind !== "component" || !affected.has(edge.to) || affected.has(edge.from)) continue;
      affected.add(edge.from);
      changed = true;
    }
  }
  const affectedRoutes = graph.nodes.filter((item) => affected.has(item.id)).flatMap((item) => item.routes);
  return {
    schemaVersion: "1.0.0",
    target: node.id,
    directParents: [...new Set(directParents)],
    affectedComponents: [...affected],
    affectedRoutes: [...new Set(affectedRoutes)]
  };
}
