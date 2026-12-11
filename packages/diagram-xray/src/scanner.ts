import { createHash } from "node:crypto";
import { stat, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createMermaidSourceBlock, extractMermaidSourceBlocks, repairMermaidSource, scanMermaidSource } from "@ai-in-the-loop/xray-core";
import type { ArtifactUnit, MermaidSourceBlock, ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { repairDrawioSource, scanDrawioSource } from "./drawio.js";

export interface DiagramScanOptions { maxBytes?: number }
export interface DiagramRepairResult { before: ScanResult; after: ScanResult; modified: boolean; actions: string[] }

type DiagramKind = "drawio" | "mermaid" | "svg";
const supported = new Set([".mmd", ".mermaid", ".svg", ".md", ".drawio", ".dio"]);

function diagramKind(filePath: string): DiagramKind {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".drawio.svg") || lower.endsWith(".drawio") || lower.endsWith(".dio")) return "drawio";
  return lower.endsWith(".svg") ? "svg" : "mermaid";
}
function hash(bytes: Buffer): string { return createHash("sha256").update(bytes).digest("hex"); }
function anomaly(code: string, severity: XrayAnomaly["severity"], unitIndex: number, message: string, evidence: XrayAnomaly["evidence"] = {}): XrayAnomaly {
  const review = code === "DIAG-007"
    ? { disposition: "automatic" as const, reason: "The unclosed Mermaid fence is structurally invalid and can be identified deterministically." }
    : { disposition: "human_review" as const, reason: "SVG geometry and visual intent require explicit source-level confirmation." };
  return { id: `${code}-${unitIndex}-${message}`, code, severity, unitIndex, targetIds: [], message, evidence, review };
}
function mermaidBlocks(source: string, extension: string): MermaidSourceBlock[] {
  if (extension === ".md") return extractMermaidSourceBlocks(source);
  return [createMermaidSourceBlock(source, 1, 1, source.split(/\r?\n/).length, true, 1)];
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
  return mermaidBlocks(source, extension).map((block, index) => ({
    index,
    name: extension === ".md" ? `mermaid-block-${index + 1}` : path.basename(filePath),
    hidden: false,
    sourcePath: filePath,
    shapes: [],
    metrics: {
      diagramTargetId: block.id,
      contentHash: block.contentHash,
      fenceStartLine: block.fenceStartLine,
      contentStartLine: block.contentStartLine,
      sourceEndLine: block.sourceEndLine,
      ...(block.contextHeading ? { contextHeadingLine: block.contextHeading.line, contextHeading: block.contextHeading.text } : {})
    }
  }));
}
export async function scanDiagram(filePath: string, options: DiagramScanOptions = {}): Promise<ScanResult> {
  const absolute = path.resolve(filePath);
  const extension = path.extname(absolute).toLowerCase();
  if (!supported.has(extension)) throw new Error(`Unsupported diagram format: ${extension || "(none)"}`);
  const kind = diagramKind(absolute);
  const info = await stat(absolute);
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  if (info.size > maxBytes) throw new Error(`Diagram exceeds maxBytes (${info.size} > ${maxBytes}).`);
  const bytes = await readFile(absolute);
  const source = bytes.toString("utf8");
  const drawio = kind === "drawio" ? scanDrawioSource(source) : undefined;
  const units = drawio
    ? drawio.pages.map((page) => ({ index: page.index, name: page.name, hidden: false, sourcePath: absolute, shapes: [] }))
    : unitsFor(absolute, source, extension);
  const anomalies = drawio
    ? drawio.findings
    : kind === "svg"
      ? scanSvg(source, 0)
      : mermaidBlocks(source, extension).flatMap((block, index) => {
      const findings = scanMermaidSource(block.content, index);
      if (!block.closed) {
        findings.push(anomaly("DIAG-007", "error", index, "Mermaid code fence is not closed.", { line: block.fenceStartLine }));
      }
      const lineOffset = block.contentStartLine - 1;
      return findings.map((finding) => {
        const line = finding.location?.line;
        const isFenceFinding = finding.code === "DIAG-007";
        const adjustedLine = isFenceFinding || line === undefined ? block.fenceStartLine : line + lineOffset;
        return {
          ...finding,
          targetIds: [block.id],
          evidence: {
            ...finding.evidence,
            diagramTargetId: block.id,
            contentHash: block.contentHash,
            fenceStartLine: block.fenceStartLine,
            contentStartLine: block.contentStartLine,
            sourceEndLine: block.sourceEndLine,
            ...(block.contextHeading ? { contextHeadingLine: block.contextHeading.line, contextHeading: block.contextHeading.text } : {}),
            ...(typeof finding.evidence.line === "number" && !isFenceFinding ? { line: finding.evidence.line + lineOffset } : {}),
            ...(Array.isArray(finding.evidence.definitionLines) ? {
              definitionLines: finding.evidence.definitionLines.map((value) => typeof value === "number" ? value + lineOffset : value)
            } : {})
          },
          location: { line: adjustedLine, column: 1, endLine: block.sourceEndLine }
        };
      });
    });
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
  return repairMermaidSource(source);
}
export async function repairDiagram(filePath: string, options: DiagramScanOptions = {}): Promise<DiagramRepairResult> {
  const before = await scanDiagram(filePath, options);
  const extension = path.extname(filePath).toLowerCase();
  const kind = diagramKind(filePath);
  const original = await readFile(filePath, "utf8");
  let source = original;
  const actions: string[] = [];
  if (kind === "drawio") {
    const repaired = repairDrawioSource(original);
    source = repaired.source;
    actions.push(...repaired.actions);
  } else if (extension === ".md") {
    const newline = original.includes("\r\n") ? "\r\n" : "\n";
    const lines = original.split(/\r?\n/);
    for (const block of [...extractMermaidSourceBlocks(original)].reverse()) {
      const repaired = repairMermaid(block.content);
      actions.push(...repaired.actions);
      if (repaired.source === block.content) continue;
      const replacement = repaired.source.split(/\r?\n/);
      const startIndex = block.fenceStartLine;
      const deleteCount = block.endLine - block.fenceStartLine - (block.closed ? 1 : 0);
      lines.splice(startIndex, deleteCount, ...replacement);
    }
    source = lines.join(newline);
  } else if (kind === "mermaid") {
    const repaired = repairMermaid(original);
    source = repaired.source;
    actions.push(...repaired.actions);
  }
  if (source !== original) await writeFile(filePath, source, "utf8");
  const uniqueActions = [...new Set(actions)];
  return { before, after: await scanDiagram(filePath, options), modified: source !== original, actions: uniqueActions };
}
