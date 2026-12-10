import type { XrayAnomaly } from "./types.js";

export interface MermaidSourceBlock {
  id: string;
  content: string;
  contentHash: string;
  fenceStartLine: number;
  contentStartLine: number;
  sourceEndLine: number;
  endLine: number;
  closed: boolean;
  contextHeading?: {
    line: number;
    text: string;
  };
}

const nodePattern = /\b([A-Za-z_][\w-]*)\s*\[([^\]]*)\]/g;
const mermaidDeclarations = /^(?:flowchart|graph|sequenceDiagram|stateDiagram(?:-v2)?|erDiagram|journey|gantt|pie(?:\s+showData)?|mindmap|timeline|classDiagram|gitGraph|block-beta|architecture-beta|xychart-beta|sankey-beta)\b/i;

function shortHash(content: string): string {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(content)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function review(disposition: "automatic" | "ai_review" | "human_review", reason: string) {
  return { disposition, reason };
}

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
    review: code === "DIAG-001" || code === "DIAG-004"
      ? review("automatic", "The finding has a deterministic allowlisted Mermaid normalization.")
      : code === "DIAG-002"
        ? review("human_review", "Duplicate node identity can change relationship meaning and requires source-level confirmation.")
        : review("ai_review", "The AI agent must compare the finding with the intended diagram meaning before regeneration or repair."),
    ...(line === undefined ? {} : { location: { line, column: 1 } })
  };
}

export function createMermaidSourceBlock(
  content: string,
  fenceStartLine: number,
  contentStartLine: number,
  endLine: number,
  closed: boolean,
  ordinal: number,
  contextHeading?: { line: number; text: string }
): MermaidSourceBlock {
  const contentHash = shortHash(content);
  return {
    id: `mermaid-${ordinal}-${contentHash}`,
    content,
    contentHash,
    fenceStartLine,
    contentStartLine,
    sourceEndLine: endLine,
    endLine,
    closed,
    ...(contextHeading ? { contextHeading } : {})
  };
}

export function extractMermaidSourceBlocks(source: string): MermaidSourceBlock[] {
  const lines = source.replace(/^\uFEFF/, "").split(/\r?\n/);
  const blocks: MermaidSourceBlock[] = [];
  let contextHeading: { line: number; text: string } | undefined;

  for (let index = 0; index < lines.length; index += 1) {
    const heading = /^(#{1,6})\s+(.+?)\s*$/.exec(lines[index] ?? "");
    if (heading?.[2]) contextHeading = { line: index + 1, text: heading[2].replace(/\s+#+\s*$/, "") };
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
    const blockEndLine = closingIndex >= 0 ? closingIndex + 1 : lines.length;
    blocks.push(createMermaidSourceBlock(
      lines.slice(index + 1, contentEnd).join("\n"),
      index + 1,
      index + 2,
      blockEndLine,
      closingIndex >= 0,
      blocks.length + 1,
      contextHeading
    ));
    if (closingIndex >= 0) index = closingIndex;
    else break;
  }

  return blocks;
}

export function scanMermaidSource(content: string, unitIndex = 0): XrayAnomaly[] {
  const findings: XrayAnomaly[] = [];
  const lines = content.split(/\r?\n/);
  const definitions = new Map<string, number[]>();
  const edges = new Map<string, { line: number; from: string; to: string }>();
  let nodeCount = 0;

  const meaningfulLines = lines.filter((line) => line.trim() && !line.trimStart().startsWith("%%"));
  if (meaningfulLines.length === 0) {
    findings.push(anomaly("DIAG-008", "error", unitIndex, "Mermaid source is empty.", { line: 1 }));
  } else if (!mermaidDeclarations.test(meaningfulLines[0]?.trim() ?? "")) {
    findings.push(anomaly("DIAG-009", "warning", unitIndex, "Mermaid source does not start with a recognized diagram declaration.", { line: lines.findIndex((line) => line === meaningfulLines[0]) + 1, declaration: meaningfulLines[0]?.trim() ?? "" }));
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const code = line.replace(/\s+%%.*$/, "");
    const legacy = code.match(/^\s*graph\s+(LR|RL|TD|TB|BT)\b/);
    if (legacy) {
      findings.push(anomaly("DIAG-004", "info", unitIndex, "Legacy Mermaid 'graph' declaration should use 'flowchart'.", { line: index + 1 }));
    }
    if (/--->|===>|~~=>/.test(code)) {
      findings.push(anomaly("DIAG-004", "error", unitIndex, "Invalid fabricated Mermaid arrow detected.", { line: index + 1 }));
    }
    for (const match of code.matchAll(nodePattern)) {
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
      const plainLabel = trimmed.replace(/^"|"$/g, "").replace(/<br\s*\/?\s*>/gi, " ").trim();
      if (plainLabel.length > 80) {
        findings.push(anomaly("DIAG-013", "warning", unitIndex, `Node ${id} has an oversized label that is likely to reduce diagram readability.`, { line: index + 1, nodeId: id, length: plainLabel.length, maxLength: 80 }));
      }
    }
    for (const emptyDecision of code.matchAll(/\b([A-Za-z_][\w-]*)\s*\{\s*\}/g)) {
      findings.push(anomaly("DIAG-012", "warning", unitIndex, `Decision node ${emptyDecision[1] ?? "unknown"} has no label.`, { line: index + 1, nodeId: emptyDecision[1] ?? "" }));
    }
    const edgePattern = /\b([A-Za-z_][\w-]*)(?:\[[^\]]*\]|\([^)]*\)|\{[^}]*\})?\s*(-->|-.->|==>|~~>)\s*([A-Za-z_][\w-]*)/g;
    for (const match of code.matchAll(edgePattern)) {
      const from = match[1] ?? "";
      const to = match[3] ?? "";
      const key = `${from}->${to}`;
      const duplicate = edges.get(key);
      if (duplicate) {
        findings.push(anomaly("DIAG-010", "warning", unitIndex, `Edge ${from} -> ${to} is declared more than once.`, { line: index + 1, from, to, firstLine: duplicate.line }));
      } else {
        edges.set(key, { line: index + 1, from, to });
      }
      if (from === to) {
        findings.push(anomaly("DIAG-011", "warning", unitIndex, `Node ${from} has a self-loop.`, { line: index + 1, nodeId: from }));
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
