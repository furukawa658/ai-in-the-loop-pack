import { repairMermaidSource, scanMermaidSource } from "@ai-in-the-loop/xray-core";
import { emitDrawioXml, repairDrawioSource } from "./drawio.js";

export type NodeRole = "actor" | "process" | "decision" | "datastore" | "external" | "note";
export type EdgeKind = "sync" | "async" | "data" | "fallback";
export type NodeEmphasis = "normal" | "primary" | "warning";
export type DiagramFormat = "mermaid" | "drawio";

export interface ComposeNode {
  id: string;
  label: string;
  role?: NodeRole;
  groupId?: string;
  emphasis?: NodeEmphasis;
}

export interface ComposeEdge {
  from: string;
  to: string;
  label?: string;
  kind?: EdgeKind;
}

export interface ComposeGroup {
  id: string;
  label: string;
  tier?: number;
}

export interface DiagramComposeInput {
  format?: DiagramFormat;
  intent?: "auto" | "architecture" | "workflow" | "state";
  maxNodesPerDiagram?: number;
  groups?: ComposeGroup[];
  nodes: ComposeNode[];
  edges?: ComposeEdge[];
}

interface NormalizedNode extends ComposeNode {
  role: NodeRole;
  emphasis: NodeEmphasis;
}

interface NormalizedEdge extends ComposeEdge {
  kind: EdgeKind;
}

interface NormalizedGroup extends ComposeGroup {
  tier?: number;
}

interface LayoutedNode extends NormalizedNode {
  layer: number;
  order: number;
}

interface LayoutedEdge extends NormalizedEdge {
  isBackEdge: boolean;
}

export interface ComposeAdvisory {
  code: string;
  severity: "warning" | "info";
  message: string;
  suggestedSplitGroups?: string[][];
}

export interface DiagramComposeOutput {
  status: "compiled" | "split_required";
  format: DiagramFormat;
  artifact: string;
  metrics: {
    direction: "TD" | "LR";
    nodeCount: number;
    edgeCount: number;
    maxDepth: number;
    estimatedCrossings: number;
    backEdgeCount: number;
  };
  appliedOptimizations: string[];
  advisories: ComposeAdvisory[];
  selfScan: {
    passed: boolean;
    autoRepairedCount: number;
    remainingFindings: Array<{ ruleId: string; severity: string; message: string }>;
  };
}

const idPattern = /^[a-zA-Z0-9_-]+$/;
const roles = new Set<NodeRole>(["actor", "process", "decision", "datastore", "external", "note"]);
const edgeKinds = new Set<EdgeKind>(["sync", "async", "data", "fallback"]);
const emphases = new Set<NodeEmphasis>(["normal", "primary", "warning"]);

function requireText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string" || value.trim().length === 0) throw new Error(`${field} must be a non-empty string.`);
  if (value.length > maxLength) throw new Error(`${field} exceeds ${maxLength} characters.`);
  return value.trim();
}

function normalizeInput(raw: DiagramComposeInput): {
  format: DiagramFormat;
  intent: "auto" | "architecture" | "workflow" | "state";
  maxNodesPerDiagram: number;
  nodes: NormalizedNode[];
  edges: NormalizedEdge[];
  groups: NormalizedGroup[];
} {
  if (!raw || typeof raw !== "object") throw new Error("Compose input must be an object.");
  const format = raw.format ?? "mermaid";
  if (format !== "mermaid" && format !== "drawio") throw new Error(`Unsupported compose format: ${format}.`);
  const intent = raw.intent ?? "auto";
  if (!["auto", "architecture", "workflow", "state"].includes(intent)) throw new Error(`Unsupported compose intent: ${intent}.`);
  const maxNodesPerDiagram = raw.maxNodesPerDiagram ?? 18;
  if (!Number.isInteger(maxNodesPerDiagram) || maxNodesPerDiagram < 4 || maxNodesPerDiagram > 40) {
    throw new Error("maxNodesPerDiagram must be an integer from 4 to 40.");
  }
  if (!Array.isArray(raw.nodes) || raw.nodes.length === 0) throw new Error("At least one compose node is required.");

  const groups: NormalizedGroup[] = (raw.groups ?? []).map((group, index) => {
    const id = requireText(group.id, `groups[${index}].id`, 80);
    if (!idPattern.test(id)) throw new Error(`Group id '${id}' must contain only letters, numbers, underscores, or hyphens.`);
    if (group.tier !== undefined && (!Number.isInteger(group.tier) || group.tier < 0 || group.tier > 10)) {
      throw new Error(`groups[${index}].tier must be an integer from 0 to 10.`);
    }
    return { id, label: requireText(group.label, `groups[${index}].label`, 80), tier: group.tier };
  });
  const groupIds = new Set<string>();
  for (const group of groups) {
    if (groupIds.has(group.id)) throw new Error(`Duplicate group id '${group.id}'.`);
    groupIds.add(group.id);
  }

  const nodes: NormalizedNode[] = raw.nodes.map((node, index) => {
    const id = requireText(node.id, `nodes[${index}].id`, 80);
    if (!idPattern.test(id)) throw new Error(`Node id '${id}' must contain only letters, numbers, underscores, or hyphens.`);
    const role = node.role ?? "process";
    if (!roles.has(role)) throw new Error(`Unsupported node role: ${role}.`);
    const emphasis = node.emphasis ?? "normal";
    if (!emphases.has(emphasis)) throw new Error(`Unsupported node emphasis: ${emphasis}.`);
    if (node.groupId && !groupIds.has(node.groupId)) throw new Error(`Node '${id}' references unknown group '${node.groupId}'.`);
    return { id, label: requireText(node.label, `nodes[${index}].label`, 120), role, groupId: node.groupId, emphasis };
  });
  const nodeIds = new Set<string>();
  for (const node of nodes) {
    if (nodeIds.has(node.id)) throw new Error(`Duplicate node id '${node.id}'.`);
    nodeIds.add(node.id);
  }

  const edges: NormalizedEdge[] = (raw.edges ?? []).map((edge, index) => {
    const from = requireText(edge.from, `edges[${index}].from`, 80);
    const to = requireText(edge.to, `edges[${index}].to`, 80);
    if (!nodeIds.has(from) || !nodeIds.has(to)) throw new Error(`Unknown node reference in edge '${from}' -> '${to}'.`);
    const kind = edge.kind ?? "sync";
    if (!edgeKinds.has(kind)) throw new Error(`Unsupported edge kind: ${kind}.`);
    return { from, to, label: edge.label === undefined ? undefined : requireText(edge.label, `edges[${index}].label`, 80), kind };
  });
  const edgePairs = new Set<string>();
  for (const edge of edges) {
    const pair = `${edge.from}->${edge.to}`;
    if (edgePairs.has(pair)) throw new Error(`Duplicate edge '${edge.from}' -> '${edge.to}'.`);
    edgePairs.add(pair);
  }

  return { format, intent, maxNodesPerDiagram, nodes, edges, groups };
}

function detectBackEdges(nodeIds: string[], edges: NormalizedEdge[]): Set<number> {
  const result = new Set<number>();
  const adjacent = new Map<string, Array<{ index: number; to: string }>>();
  for (const id of nodeIds) adjacent.set(id, []);
  edges.forEach((edge, index) => {
    if (edge.kind === "fallback" || edge.from === edge.to) {
      result.add(index);
      return;
    }
    adjacent.get(edge.from)?.push({ index, to: edge.to });
  });
  for (const entries of adjacent.values()) entries.sort((left, right) => left.to.localeCompare(right.to) || left.index - right.index);

  const state = new Map(nodeIds.map((id) => [id, 0 as 0 | 1 | 2]));
  const visit = (id: string): void => {
    state.set(id, 1);
    for (const edge of adjacent.get(id) ?? []) {
      const targetState = state.get(edge.to) ?? 0;
      if (targetState === 1) result.add(edge.index);
      else if (targetState === 0) visit(edge.to);
    }
    state.set(id, 2);
  };
  for (const id of [...nodeIds].sort()) if (state.get(id) === 0) visit(id);
  return result;
}

function assignLayers(nodes: NormalizedNode[], forwardEdges: NormalizedEdge[], groups: NormalizedGroup[]): Map<string, number> {
  const adjacent = new Map(nodes.map((node) => [node.id, [] as string[]]));
  const degree = new Map(nodes.map((node) => [node.id, 0]));
  const depth = new Map(nodes.map((node) => [node.id, 0]));
  for (const edge of forwardEdges) {
    adjacent.get(edge.from)?.push(edge.to);
    degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1);
  }
  for (const targets of adjacent.values()) targets.sort();
  const queue = nodes.filter((node) => (degree.get(node.id) ?? 0) === 0).map((node) => node.id).sort();
  while (queue.length > 0) {
    const current = queue.shift()!;
    const currentDepth = depth.get(current) ?? 0;
    for (const target of adjacent.get(current) ?? []) {
      depth.set(target, Math.max(depth.get(target) ?? 0, currentDepth + 1));
      const nextDegree = (degree.get(target) ?? 1) - 1;
      degree.set(target, nextDegree);
      if (nextDegree === 0) {
        queue.push(target);
        queue.sort();
      }
    }
  }

  const tiers = new Map(groups.filter((group) => group.tier !== undefined).map((group) => [group.id, group.tier!]));
  const scores = nodes.map((node) => ({
    id: node.id,
    score: (node.groupId && tiers.has(node.groupId) ? tiers.get(node.groupId)! * 100 : 0) + (depth.get(node.id) ?? 0) * 2 + (node.role === "datastore" ? 1 : 0)
  }));
  const ranks = [...new Set(scores.map((item) => item.score))].sort((left, right) => left - right);
  const rankMap = new Map(ranks.map((score, index) => [score, index]));
  return new Map(scores.map((item) => [item.id, rankMap.get(item.score) ?? 0]));
}

function orderWithBarycenter(
  nodes: NormalizedNode[],
  layers: Map<string, number>,
  forwardEdges: NormalizedEdge[]
): { order: Map<string, number>; estimatedCrossings: number } {
  const byLayer = new Map<number, string[]>();
  const groups = new Map(nodes.filter((node) => node.groupId).map((node) => [node.id, node.groupId!]));
  for (const node of nodes) {
    const layer = layers.get(node.id) ?? 0;
    const entries = byLayer.get(layer) ?? [];
    entries.push(node.id);
    byLayer.set(layer, entries);
  }
  const maxLayer = Math.max(0, ...byLayer.keys());
  for (const entries of byLayer.values()) {
    entries.sort((left, right) => (groups.get(left) ?? "\uffff").localeCompare(groups.get(right) ?? "\uffff") || left.localeCompare(right));
  }

  const parents = new Map(nodes.map((node) => [node.id, [] as string[]]));
  const children = new Map(nodes.map((node) => [node.id, [] as string[]]));
  for (const edge of forwardEdges) {
    parents.get(edge.to)?.push(edge.from);
    children.get(edge.from)?.push(edge.to);
  }
  const sortLayer = (entries: string[], positions: Map<string, number>, relation: Map<string, string[]>): void => {
    const currentPositions = new Map(entries.map((id, index) => [id, index]));
    const barycenters = new Map(entries.map((id) => {
      const linked = (relation.get(id) ?? []).filter((linkedId) => positions.has(linkedId));
      return [id, linked.length === 0 ? currentPositions.get(id)! : linked.reduce((sum, linkedId) => sum + positions.get(linkedId)!, 0) / linked.length];
    }));
    entries.sort((left, right) => {
      const difference = (barycenters.get(left) ?? 0) - (barycenters.get(right) ?? 0);
      if (Math.abs(difference) > 1e-6) return difference;
      return (groups.get(left) ?? "\uffff").localeCompare(groups.get(right) ?? "\uffff") || left.localeCompare(right);
    });
  };

  for (let pass = 0; pass < 3; pass++) {
    for (let layer = 1; layer <= maxLayer; layer++) sortLayer(byLayer.get(layer) ?? [], new Map((byLayer.get(layer - 1) ?? []).map((id, index) => [id, index])), parents);
    for (let layer = maxLayer - 1; layer >= 0; layer--) sortLayer(byLayer.get(layer) ?? [], new Map((byLayer.get(layer + 1) ?? []).map((id, index) => [id, index])), children);
  }

  const order = new Map<string, number>();
  for (const entries of byLayer.values()) entries.forEach((id, index) => order.set(id, index));
  let estimatedCrossings = 0;
  for (let layer = 0; layer < maxLayer; layer++) {
    const layerEdges = forwardEdges
      .filter((edge) => layers.get(edge.from) === layer && layers.get(edge.to) === layer + 1)
      .map((edge) => ({ source: order.get(edge.from) ?? 0, target: order.get(edge.to) ?? 0 }))
      .sort((left, right) => left.source - right.source || left.target - right.target);
    for (let left = 0; left < layerEdges.length; left++) {
      for (let right = left + 1; right < layerEdges.length; right++) {
        if (layerEdges[left]!.target > layerEdges[right]!.target) estimatedCrossings++;
      }
    }
  }
  return { order, estimatedCrossings };
}

function suggestedSplits(nodes: NormalizedNode[], limit: number): string[][] {
  const grouped = new Map<string, string[]>();
  for (const node of nodes) {
    const key = node.groupId ?? "__ungrouped__";
    const entries = grouped.get(key) ?? [];
    entries.push(node.id);
    grouped.set(key, entries);
  }
  const result: string[][] = [];
  for (const entries of grouped.values()) {
    for (let index = 0; index < entries.length; index += limit) result.push(entries.slice(index, index + limit));
  }
  return result;
}

function escapeLabel(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/\r?\n/g, "<br/>");
}

function mermaidNode(node: LayoutedNode): string {
  const label = escapeLabel(node.label);
  const shapes: Record<NodeRole, [string, string]> = {
    actor: ["([\"", "\"])"],
    process: ["(\"", "\")"],
    decision: ["{\"", "\"}"],
    datastore: ["[(\"", "\")]"],
    external: ["[[\"", "\"]]"],
    note: [">\"", "\"]"]
  };
  const [open, close] = shapes[node.role];
  return `${node.id}${open}${label}${close}`;
}

function mermaidEdge(edge: LayoutedEdge): string {
  const arrows: Record<EdgeKind, string> = { sync: "-->", async: "-.->", data: "==>", fallback: "-.->" };
  if (!edge.label) return `${edge.from}${arrows[edge.kind]}${edge.to}`;
  const label = escapeLabel(edge.label).replace(/\|/g, "/");
  if (edge.kind === "async" || edge.kind === "fallback") return `${edge.from} -. "${label}" .-> ${edge.to}`;
  if (edge.kind === "data") return `${edge.from} == "${label}" ==> ${edge.to}`;
  return `${edge.from} -- "${label}" --> ${edge.to}`;
}

function emitMermaid(
  direction: "TD" | "LR",
  nodes: LayoutedNode[],
  edges: LayoutedEdge[],
  groups: NormalizedGroup[]
): string {
  const lines = [`flowchart ${direction}`];
  const sortedNodes = [...nodes].sort((left, right) => left.layer - right.layer || left.order - right.order || left.id.localeCompare(right.id));
  const validGroups = new Set(groups.map((group) => group.id));
  const sortedGroups = [...groups].sort((left, right) => (left.tier ?? Number.MAX_SAFE_INTEGER) - (right.tier ?? Number.MAX_SAFE_INTEGER) || left.id.localeCompare(right.id));
  for (const group of sortedGroups) {
    const members = sortedNodes.filter((node) => node.groupId === group.id);
    if (members.length === 0) continue;
    lines.push(`  subgraph ${group.id} ["${escapeLabel(group.label)}"]`);
    members.forEach((node) => lines.push(`    ${mermaidNode(node)}`));
    lines.push("  end");
  }
  for (const node of sortedNodes) {
    if (node.groupId && validGroups.has(node.groupId)) continue;
    lines.push(`  ${mermaidNode(node)}`);
  }
  const sortedEdges = [...edges].sort((left, right) => Number(left.isBackEdge) - Number(right.isBackEdge) || left.from.localeCompare(right.from) || left.to.localeCompare(right.to));
  sortedEdges.forEach((edge) => lines.push(`  ${mermaidEdge(edge)}`));
  const primary = sortedNodes.filter((node) => node.emphasis === "primary").map((node) => node.id);
  const warning = sortedNodes.filter((node) => node.emphasis === "warning").map((node) => node.id);
  if (primary.length > 0 || warning.length > 0) {
    lines.push("  classDef primary fill:#eff6ff,stroke:#2563eb,stroke-width:2px");
    lines.push("  classDef warning fill:#fef2f2,stroke:#dc2626,stroke-width:2px");
    if (primary.length > 0) lines.push(`  class ${primary.join(",")} primary`);
    if (warning.length > 0) lines.push(`  class ${warning.join(",")} warning`);
  }
  return lines.join("\n");
}

export function diagramxCompose(rawInput: DiagramComposeInput): DiagramComposeOutput {
  const input = normalizeInput(rawInput);

  const advisories: ComposeAdvisory[] = [];
  const appliedOptimizations: string[] = [];
  const degrees = new Map<string, number>();
  for (const edge of input.edges) {
    degrees.set(edge.from, (degrees.get(edge.from) ?? 0) + 1);
    degrees.set(edge.to, (degrees.get(edge.to) ?? 0) + 1);
  }
  for (const [nodeId, degree] of [...degrees].sort(([left], [right]) => left.localeCompare(right))) {
    if (degree >= 7) advisories.push({ code: "COMPOSE-HUB-OVERLOAD", severity: "warning", message: `Node '${nodeId}' has ${degree} connections and should be split or abstracted.` });
  }

  const backEdgeIndices = detectBackEdges(input.nodes.map((node) => node.id), input.edges);
  const forwardEdges = input.edges.filter((_, index) => !backEdgeIndices.has(index));
  const layers = assignLayers(input.nodes, forwardEdges, input.groups);
  const { order, estimatedCrossings } = orderWithBarycenter(input.nodes, layers, forwardEdges);
  const maxDepth = Math.max(0, ...layers.values()) + 1;
  const breadth = new Map<number, number>();
  for (const layer of layers.values()) breadth.set(layer, (breadth.get(layer) ?? 0) + 1);
  const maxBreadth = Math.max(0, ...breadth.values());
  const direction: "TD" | "LR" = input.intent !== "architecture" && input.groups.length === 0 && maxDepth <= 5 && maxBreadth <= 3 ? "LR" : "TD";
  appliedOptimizations.push(`Selected ${direction} from graph depth ${maxDepth} and breadth ${maxBreadth}.`);
  appliedOptimizations.push(`Applied three-pass barycenter ordering with ${estimatedCrossings} estimated crossing(s).`);
  if (backEdgeIndices.size > 0) appliedOptimizations.push(`Isolated ${backEdgeIndices.size} back or fallback edge(s) during layering.`);

  if (input.nodes.length > input.maxNodesPerDiagram) {
    const splitGroups = suggestedSplits(input.nodes, input.maxNodesPerDiagram);
    advisories.unshift({
      code: "COMPOSE-NODE-LIMIT-EXCEEDED",
      severity: "warning",
      message: `Node count ${input.nodes.length} exceeds the per-diagram limit of ${input.maxNodesPerDiagram}.`,
      suggestedSplitGroups: splitGroups
    });
    return {
      status: "split_required",
      format: input.format,
      artifact: "",
      metrics: { direction, nodeCount: input.nodes.length, edgeCount: input.edges.length, maxDepth, estimatedCrossings, backEdgeCount: backEdgeIndices.size },
      appliedOptimizations,
      advisories,
      selfScan: { passed: false, autoRepairedCount: 0, remainingFindings: [] }
    };
  }

  const layoutedNodes = input.nodes.map((node) => ({ ...node, layer: layers.get(node.id) ?? 0, order: order.get(node.id) ?? 0 }));
  const layoutedEdges = input.edges.map((edge, index) => ({ ...edge, isBackEdge: backEdgeIndices.has(index) }));
  if (input.format === "drawio") {
    const emitted = emitDrawioXml({ direction, groups: input.groups, nodes: layoutedNodes, edges: layoutedEdges });
    const repaired = repairDrawioSource(emitted);
    const findings = repaired.findings.map((item) => ({ ruleId: item.code, severity: item.severity, message: item.message }));
    return {
      status: "compiled",
      format: input.format,
      artifact: repaired.source,
      metrics: { direction, nodeCount: input.nodes.length, edgeCount: input.edges.length, maxDepth, estimatedCrossings, backEdgeCount: backEdgeIndices.size },
      appliedOptimizations: [
        ...appliedOptimizations,
        "Compiled deterministic uncompressed draw.io XML.",
        ...(repaired.autoRepairedCount > 0 ? [`Applied ${repaired.autoRepairedCount} bounded draw.io geometry repair action(s).`] : [])
      ],
      advisories,
      selfScan: { passed: findings.length === 0, autoRepairedCount: repaired.autoRepairedCount, remainingFindings: findings }
    };
  }

  const emitted = emitMermaid(direction, layoutedNodes, layoutedEdges, input.groups);
  const repaired = repairMermaidSource(emitted);
  const findings = scanMermaidSource(repaired.source, 0).map((item) => ({ ruleId: item.code, severity: item.severity, message: item.message }));
  return {
    status: "compiled",
    format: input.format,
    artifact: repaired.source,
    metrics: { direction, nodeCount: input.nodes.length, edgeCount: input.edges.length, maxDepth, estimatedCrossings, backEdgeCount: backEdgeIndices.size },
    appliedOptimizations: [
      ...appliedOptimizations,
      ...(repaired.actions.length > 0 ? [`Applied ${repaired.actions.length} bounded Mermaid normalization action(s).`] : [])
    ],
    advisories,
    selfScan: { passed: findings.length === 0, autoRepairedCount: repaired.actions.length, remainingFindings: findings }
  };
}
