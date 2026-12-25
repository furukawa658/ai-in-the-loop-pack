export const DIAGRAM_NODE_LIMIT = 80;

export interface SheetDiagram {
  format: "mermaid";
  nodeCount: number;
  truncated: boolean;
  source: string;
}

export interface DiagramNode {
  /** Stable cell ID; non-alphanumeric characters become "_" in the Mermaid node ID. */
  id: string;
  label: string;
  group: string;
  highlighted?: boolean;
}

export interface DiagramEdge {
  from: string;
  to: string;
}

export function mermaidId(id: string): string {
  return id.replace(/[^A-Za-z0-9_]/g, "_");
}

function label(text: string): string {
  return text.replace(/"/g, "#quot;").replace(/[\r\n]+/g, " ");
}

/** Renders value flow (precedent --> dependent) grouped by worksheet. */
export function renderMermaid(nodes: DiagramNode[], edges: DiagramEdge[]): string {
  const groups = new Map<string, DiagramNode[]>();
  for (const node of nodes) {
    const members = groups.get(node.group);
    if (members) members.push(node);
    else groups.set(node.group, [node]);
  }
  const lines = ["flowchart LR"];
  let groupIndex = 0;
  for (const [group, members] of groups) {
    groupIndex += 1;
    lines.push(`  subgraph sheet_${groupIndex}["${label(group)}"]`);
    for (const node of members) lines.push(`    ${mermaidId(node.id)}["${label(node.label)}"]`);
    lines.push("  end");
  }
  for (const edge of edges) lines.push(`  ${mermaidId(edge.from)} --> ${mermaidId(edge.to)}`);
  const highlighted = nodes.filter((node) => node.highlighted).map((node) => mermaidId(node.id));
  if (highlighted.length > 0) {
    lines.push("  classDef changed stroke-width:3px,stroke-dasharray:4 2");
    lines.push(`  class ${highlighted.join(",")} changed`);
  }
  return lines.join("\n");
}
