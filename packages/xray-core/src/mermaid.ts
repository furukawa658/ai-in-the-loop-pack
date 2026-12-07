import type { XrayAnomaly } from "./types.js";

export interface MermaidSourceBlock {
  content: string;
  fenceStartLine: number;
  contentStartLine: number;
  endLine: number;
  closed: boolean;
}

const nodePattern = /\b([A-Za-z_][\w-]*)\s*\[([^\]]*)\]/g;

function anomaly(
  code: string,
  severity: XrayAnomaly["severity"],
  unitIndex: number,
  message: string,
  evidence: XrayAnomaly["evidence"] = {}
): XrayAnomaly {
  const line = typeof evidence.line === "number" ? evidence.line : undefined;
  return {
    id: `${code}-${unitIndex}-${message}`,
    code,
    severity,
    unitIndex,
    targetIds: [],
    message,
    evidence,
    ...(line === undefined ? {} : { location: { line, column: 1 } })
  };
}

export function extractMermaidSourceBlocks(source: string): MermaidSourceBlock[] {
  const lines = source.replace(/^\uFEFF/, "").split(/\r?\n/);
  const blocks: MermaidSourceBlock[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const opening = /^\s*(`{3,}|~{3,})[\t ]*mermaid(?:[\t ].*)?$/i.exec(lines[index] ?? "");
    const marker = opening?.[1];
    if (!marker) continue;

    const closingPattern = new RegExp(`^\\s*\\${marker[0]}{${marker.length},}\\s*$`);
    let closingIndex = -1;
    for (let candidate = index + 1; candidate < lines.length; candidate += 1) {
      if (closingPattern.test(lines[candidate] ?? "")) {
        closingIndex = candidate;
        break;
      }
    }

    const contentEnd = closingIndex >= 0 ? closingIndex : lines.length;
    blocks.push({
      content: lines.slice(index + 1, contentEnd).join("\n"),
      fenceStartLine: index + 1,
      contentStartLine: index + 2,
      endLine: closingIndex >= 0 ? closingIndex + 1 : lines.length,
      closed: closingIndex >= 0
    });
    if (closingIndex >= 0) index = closingIndex;
    else break;
  }

  return blocks;
}

export function scanMermaidSource(content: string, unitIndex = 0): XrayAnomaly[] {
  const findings: XrayAnomaly[] = [];
  const lines = content.split(/\r?\n/);
  const definitions = new Map<string, number[]>();
  let nodeCount = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const legacy = line.match(/^\s*graph\s+(LR|RL|TD|TB|BT)\b/);
    if (legacy) {
      findings.push(anomaly("DIAG-004", "info", unitIndex, "Legacy Mermaid 'graph' declaration should use 'flowchart'.", { line: index + 1 }));
    }
    if (/--->|===>|~~=>/.test(line)) {
      findings.push(anomaly("DIAG-004", "error", unitIndex, "Invalid fabricated Mermaid arrow detected.", { line: index + 1 }));
    }
    for (const match of line.matchAll(nodePattern)) {
      nodeCount += 1;
      const id = match[1] ?? "";
      const label = match[2] ?? "";
      const locations = definitions.get(id) ?? [];
      locations.push(index + 1);
      definitions.set(id, locations);
      const trimmed = label.trim();
      if (trimmed && !/^"[\s\S]*"$/.test(trimmed) && /[()/:?&,+]/.test(trimmed)) {
        findings.push(anomaly("DIAG-001", "error", unitIndex, `Node ${id} has an unquoted Mermaid label with special characters.`, { line: index + 1, nodeId: id, label: trimmed }));
      }
    }
  }

  for (const [id, definitionLines] of definitions) {
    if (definitionLines.length > 1) {
      findings.push(anomaly(
        "DIAG-002",
        "warning",
        unitIndex,
        `Node id ${id} is defined ${definitionLines.length} times.`,
        { line: definitionLines[1] ?? definitionLines[0] ?? 1, nodeId: id, count: definitionLines.length, definitionLines }
      ));
    }
  }
  if (/^\s*(?:flowchart|graph)\s+LR\b/m.test(content) && nodeCount >= 8) {
    findings.push(anomaly("DIAG-003", "warning", unitIndex, "A dense left-to-right flowchart is likely to overflow horizontally.", { nodeCount }));
  }
  return findings;
}

export function repairMermaidSource(source: string): { source: string; actions: string[] } {
  let output = source;
  const actions: string[] = [];
  output = output.replace(/(^|\n)(\s*)graph(\s+(?:LR|RL|TD|TB|BT)\b)/g, (_match, leading, spaces, direction) => {
    actions.push("DIAG-004: normalized graph declaration to flowchart");
    return `${leading}${spaces}flowchart${direction}`;
  });
  for (const replacement of [/(--->)/g, /(===>)/g, /(~~=>)/g]) {
    output = output.replace(replacement, () => {
      actions.push("DIAG-004: normalized invalid arrow to -->");
      return "-->";
    });
  }
  output = output.replace(nodePattern, (whole, id: string, label: string) => {
    const trimmed = label.trim();
    if (trimmed && !/^"[\s\S]*"$/.test(trimmed) && /[()/:?&,+]/.test(trimmed)) {
      const escaped = trimmed.replace(/"/g, "\\\"");
      actions.push(`DIAG-001: quoted label for ${id}`);
      return `${id}["${escaped}"]`;
    }
    return whole;
  });
  return { source: output, actions: [...new Set(actions)] };
}
