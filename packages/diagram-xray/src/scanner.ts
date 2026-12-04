import { createHash } from "node:crypto";
import { stat, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ArtifactUnit, ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";

export interface DiagramScanOptions { maxBytes?: number }
export interface DiagramRepairResult { before: ScanResult; after: ScanResult; modified: boolean; actions: string[] }

const supported = new Set([".mmd", ".mermaid", ".svg", ".md"]);
const mermaidFence = /```(?:mermaid)?\s*\r?\n([\s\S]*?)```/gi;
const nodePattern = /\b([A-Za-z_][\w-]*)\s*\[([^\]]*)\]/g;

function hash(bytes: Buffer): string { return createHash("sha256").update(bytes).digest("hex"); }
function anomaly(code: string, severity: XrayAnomaly["severity"], unitIndex: number, message: string, evidence: XrayAnomaly["evidence"] = {}): XrayAnomaly {
  return { id: `${code}-${unitIndex}-${message}`, code, severity, unitIndex, targetIds: [], message, evidence };
}
function mermaidBlocks(source: string, extension: string): Array<{ content: string; offset: number }> {
  if (extension !== ".md") return [{ content: source, offset: 0 }];
  const blocks: Array<{ content: string; offset: number }> = [];
  for (const match of source.matchAll(mermaidFence)) blocks.push({ content: match[1] ?? "", offset: match.index ?? 0 });
  return blocks;
}
function scanMermaid(content: string, unitIndex: number): XrayAnomaly[] {
  const findings: XrayAnomaly[] = [];
  const lines = content.split(/\r?\n/);
  const definitions = new Map<string, number>();
  let nodeCount = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const legacy = line.match(/^\s*graph\s+(LR|RL|TD|TB|BT)\b/);
    if (legacy) findings.push(anomaly("DIAG-004", "info", unitIndex, "Legacy Mermaid 'graph' declaration should use 'flowchart'.", { line: index + 1 }));
    if (/--->|===>|~~=>/.test(line)) findings.push(anomaly("DIAG-004", "error", unitIndex, "Invalid fabricated Mermaid arrow detected.", { line: index + 1 }));
    for (const match of line.matchAll(nodePattern)) {
      nodeCount += 1;
      const id = match[1] ?? "";
      const label = match[2] ?? "";
      definitions.set(id, (definitions.get(id) ?? 0) + 1);
      const trimmed = label.trim();
      if (trimmed && !/^"[\s\S]*"$/.test(trimmed) && /[()/:?&,+]/.test(trimmed)) {
        findings.push(anomaly("DIAG-001", "error", unitIndex, `Node ${id} has an unquoted Mermaid label with special characters.`, { line: index + 1, nodeId: id, label: trimmed }));
      }
    }
  }
  for (const [id, count] of definitions) if (count > 1) findings.push(anomaly("DIAG-002", "warning", unitIndex, `Node id ${id} is defined ${count} times.`, { nodeId: id, count }));
  if (/^\s*(?:flowchart|graph)\s+LR\b/m.test(content) && nodeCount >= 8) findings.push(anomaly("DIAG-003", "warning", unitIndex, "A dense left-to-right flowchart is likely to overflow horizontally.", { nodeCount }));
  return findings;
}
function attrs(tag: string): Record<string, number> {
  const values: Record<string, number> = {};
  for (const key of ["x", "y", "width", "height", "font-size"]) {
    const match = tag.match(new RegExp(`${key}=["'](-?\\d+(?:\\.\\d+)?)(?:px)?["']`, "i"));
    if (match) values[key] = Number(match[1] ?? 0);
  }
  return values;
}
function scanSvg(content: string, unitIndex: number): XrayAnomaly[] {
  const findings: XrayAnomaly[] = [];
  const viewBoxValues = content.match(/viewBox=["']([^"']+)["']/i)?.[1]?.split(/\s+/).map(Number) ?? [];
  const viewBox = viewBoxValues.length === 4
    ? { x: viewBoxValues[0] ?? 0, y: viewBoxValues[1] ?? 0, width: viewBoxValues[2] ?? 0, height: viewBoxValues[3] ?? 0 }
    : undefined;
  const texts = [...content.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/gi)].map((match, index) => ({
    index,
    tag: match[0] ?? "",
    attributes: attrs(match[0] ?? ""),
    text: (match[2] ?? "").replace(/<[^>]+>/g, "").trim()
  }));
  for (const item of texts) {
    const x = item.attributes.x ?? 0;
    const y = item.attributes.y ?? 0;
    const fontSize = item.attributes["font-size"] ?? 14;
    const estimatedWidth = item.text.length * fontSize * (/[\u3000-\u9fff]/.test(item.text) ? 1 : 0.58);
    if (viewBox && (x < viewBox.x || y - fontSize < viewBox.y || x + estimatedWidth > viewBox.x + viewBox.width || y > viewBox.y + viewBox.height)) {
      findings.push(anomaly("DIAG-005", "error", unitIndex, `SVG text '${item.text.slice(0, 40)}' may overflow the viewBox.`, { textIndex: item.index, estimatedWidth }));
    }
    for (const peer of texts.slice(0, item.index)) {
      const peerY = peer.attributes.y ?? 0;
      const peerSize = peer.attributes["font-size"] ?? 14;
      if (Math.abs(y - peerY) < Math.max(fontSize, peerSize) * 0.8 && Math.abs((item.attributes.x ?? 0) - (peer.attributes.x ?? 0)) < Math.max(estimatedWidth, peer.text.length * peerSize * 0.58)) {
        findings.push(anomaly("DIAG-006", "warning", unitIndex, `SVG text labels '${peer.text.slice(0, 24)}' and '${item.text.slice(0, 24)}' may collide.`, { textIndex: item.index, peerIndex: peer.index }));
      }
    }
  }
  return findings;
}
function unitsFor(filePath: string, source: string, extension: string): ArtifactUnit[] {
  if (extension === ".svg") return [{ index: 0, name: path.basename(filePath), hidden: false, sourcePath: filePath, shapes: [] }];
  return mermaidBlocks(source, extension).map((block, index) => ({ index, name: extension === ".md" ? `mermaid-block-${index + 1}` : path.basename(filePath), hidden: false, sourcePath: filePath, shapes: [] }));
}
export async function scanDiagram(filePath: string, options: DiagramScanOptions = {}): Promise<ScanResult> {
  const absolute = path.resolve(filePath);
  const extension = path.extname(absolute).toLowerCase();
  if (!supported.has(extension)) throw new Error(`Unsupported diagram format: ${extension || "(none)"}`);
  const info = await stat(absolute);
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  if (info.size > maxBytes) throw new Error(`Diagram exceeds maxBytes (${info.size} > ${maxBytes}).`);
  const bytes = await readFile(absolute);
  const source = bytes.toString("utf8");
  const units = unitsFor(absolute, source, extension);
  const anomalies = extension === ".svg"
    ? scanSvg(source, 0)
    : mermaidBlocks(source, extension).flatMap((block, index) => scanMermaid(block.content, index));
  return {
    schemaVersion: "1.0.0",
    scanId: `diagram-${hash(bytes).slice(0, 12)}`,
    domain: "diagram",
    provider: "DIAGRAM-X-RAY",
    targetPath: absolute,
    targetHash: hash(bytes),
    scannedAt: new Date().toISOString(),
    summary: { targetCount: units.length, errorCount: anomalies.filter((item) => item.severity === "error").length, warningCount: anomalies.filter((item) => item.severity === "warning").length, infoCount: anomalies.filter((item) => item.severity === "info").length },
    units,
    anomalies
  };
}
export function repairMermaid(source: string): { source: string; actions: string[] } {
  let output = source;
  const actions: string[] = [];
  output = output.replace(/(^|\n)(\s*)graph(\s+(?:LR|RL|TD|TB|BT)\b)/g, (_match, leading, spaces, direction) => { actions.push("DIAG-004: normalized graph declaration to flowchart"); return `${leading}${spaces}flowchart${direction}`; });
  for (const replacement of [/(--->)/g, /(===>)/g, /(~~=>)/g]) output = output.replace(replacement, () => { actions.push("DIAG-004: normalized invalid arrow to -->"); return "-->"; });
  output = output.replace(nodePattern, (whole, id: string, label: string) => {
    const trimmed = label.trim();
    if (trimmed && !/^"[\s\S]*"$/.test(trimmed) && /[()/:?&,+]/.test(trimmed)) {
      const escaped = trimmed.replace(/"/g, "\\\"");
      actions.push(`DIAG-001: quoted label for ${id}`);
      return `${id}["${escaped}"]`;
    }
    return whole;
  });
  const uniqueActions = [...new Set(actions)];
  return { source: output, actions: uniqueActions };
}
export async function repairDiagram(filePath: string, options: DiagramScanOptions = {}): Promise<DiagramRepairResult> {
  const before = await scanDiagram(filePath, options);
  const extension = path.extname(filePath).toLowerCase();
  const original = await readFile(filePath, "utf8");
  let source = original;
  const actions: string[] = [];
  if (extension === ".md") {
    source = original.replace(mermaidFence, (whole, block: string) => {
      const repaired = repairMermaid(block);
      actions.push(...repaired.actions);
      return whole.replace(block, repaired.source);
    });
  } else if (extension !== ".svg") {
    const repaired = repairMermaid(original);
    source = repaired.source;
    actions.push(...repaired.actions);
  }
  if (source !== original) await writeFile(filePath, source, "utf8");
  const uniqueActions = [...new Set(actions)];
  return { before, after: await scanDiagram(filePath, options), modified: source !== original, actions: uniqueActions };
}
