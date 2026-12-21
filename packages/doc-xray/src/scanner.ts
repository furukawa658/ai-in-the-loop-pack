import { createHash, randomUUID } from "node:crypto";
import { access, open } from "node:fs/promises";
import path from "node:path";
import { extractMermaidSourceBlocks, scanMermaidSource } from "@ai-in-the-loop/xray-core";
import type {
  ArtifactShape,
  ArtifactUnit,
  EvidenceValue,
  ScanResult,
  XrayAnomaly
} from "@ai-in-the-loop/xray-core";
import { scanDocxNative } from "./native.js";

export interface MarkdownScanOptions {
  maxBytes?: number;
}

export interface DocxScanOptions extends MarkdownScanOptions {
  maxArchiveEntries?: number;
  maxExpandedBytes?: number;
  maxXmlEntities?: number;
  nativeWasmPath?: string;
}

interface BlockShape extends ArtifactShape {
  line: number;
  endLine: number;
}

interface HeadingBlock extends BlockShape {
  headingLevel: number;
  headingId: string;
}

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const MAX_MARKDOWN_LINES = 100_000;
const MAX_MARKDOWN_BLOCKS = 20_000;
const MAX_MARKDOWN_ANOMALIES = 20_000;

export async function readBoundedDocument(filePath: string, maxBytes: number): Promise<Buffer> {
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) throw new Error("maxBytes must be a positive integer.");
  const handle = await open(filePath, "r");
  try {
    const initialSize = (await handle.stat()).size;
    if (initialSize > maxBytes) {
      throw new Error(`Document size ${initialSize} exceeds the ${maxBytes}-byte size limit.`);
    }
    const buffer = Buffer.allocUnsafe(initialSize + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== initialSize) {
      throw new Error(`Document changed while reading and crossed the ${maxBytes}-byte size limit.`);
    }
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

function slug(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\{#([^}]+)\}\s*$/, "")
    .replace(/[`*_~]/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-") || "section";
}

function explicitId(text: string): string | undefined {
  return /\{#([^}]+)\}\s*$/.exec(text)?.[1]?.trim();
}

function cells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const result: string[] = [];
  let current = "";
  let escaped = false;
  for (const char of trimmed) {
    if (escaped) {
      current += char;
      escaped = false;
    } else if (char === "\\") {
      escaped = true;
    } else if (char === "|") {
      result.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  result.push(current.trim());
  return result;
}

function isTableDelimiter(line: string): boolean {
  const values = cells(line);
  return values.length >= 1 && values.every((value) => /^:?-{3,}:?$/.test(value));
}

function anomaly(
  sequence: { value: number },
  code: string,
  severity: "error" | "warning",
  targetIds: string[],
  message: string,
  evidence: Record<string, EvidenceValue>
): XrayAnomaly {
  sequence.value += 1;
  if (sequence.value > MAX_MARKDOWN_ANOMALIES) {
    throw new Error(`Markdown anomaly limit exceeded: ${sequence.value} > ${MAX_MARKDOWN_ANOMALIES}.`);
  }
  return {
    id: `md-anomaly-${sequence.value}`,
    code,
    severity,
    unitIndex: 1,
    targetIds,
    message,
    evidence,
    review: {
      disposition: "ai_review",
      reason: "The agent must compare the document finding with the intended source and surrounding context before editing."
    }
  };
}

export async function scanDocx(targetPath: string, options: DocxScanOptions = {}): Promise<ScanResult> {
  const resolvedPath = path.resolve(targetPath);
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const bytes = await readBoundedDocument(resolvedPath, maxBytes);
  const native = await scanDocxNative(bytes, {
    maxArchiveEntries: options.maxArchiveEntries ?? 2_000,
    maxExpandedBytes: options.maxExpandedBytes ?? 50 * 1024 * 1024,
    maxXmlEntities: options.maxXmlEntities ?? 1_000
  }, options.nativeWasmPath);
  const units = native.units.map((unit) => ({ ...unit, name: path.basename(resolvedPath) }));
  return {
    schemaVersion: "1.0.0",
    scanId: `docx-${randomUUID()}`,
    domain: "doc-xray",
    provider: native.provider,
    targetPath: resolvedPath,
    targetHash: createHash("sha256").update(bytes).digest("hex"),
    scannedAt: new Date().toISOString(),
    summary: { targetCount: units.length, errorCount: native.anomalies.length, warningCount: 0, infoCount: 0 },
    units,
    anomalies: native.anomalies
  };
}

export async function scanDocument(targetPath: string, options: DocxScanOptions = {}): Promise<ScanResult> {
  const extension = path.extname(targetPath).toLowerCase();
  if (extension === ".docx") return scanDocx(targetPath, options);
  if (extension === ".md") return scanMarkdown(targetPath, options);
  throw new Error(`Unsupported document format: ${extension || "(none)"}.`);
}

export async function scanMarkdown(targetPath: string, options: MarkdownScanOptions = {}): Promise<ScanResult> {
  const resolvedPath = path.resolve(targetPath);
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const bytes = await readBoundedDocument(resolvedPath, maxBytes);
  const content = bytes.toString("utf8");
  const lines = content.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines.length > MAX_MARKDOWN_LINES) {
    throw new Error(`Markdown line limit exceeded: ${lines.length} > ${MAX_MARKDOWN_LINES}.`);
  }
  const blocks: BlockShape[] = [];
  const appendBlock = (block: BlockShape): void => {
    if (blocks.length >= MAX_MARKDOWN_BLOCKS) {
      throw new Error(`Markdown block limit exceeded: ${blocks.length + 1} > ${MAX_MARKDOWN_BLOCKS}.`);
    }
    blocks.push(block);
  };
  const headings: HeadingBlock[] = [];
  const anomalies: XrayAnomaly[] = [];
  const appendAnomaly = (finding: XrayAnomaly): void => {
    if (anomalies.length >= MAX_MARKDOWN_ANOMALIES) {
      throw new Error(`Markdown anomaly limit exceeded: ${anomalies.length + 1} > ${MAX_MARKDOWN_ANOMALIES}.`);
    }
    anomalies.push(finding);
  };
  const sequence = { value: 0 };
  const headingIds = new Map<string, HeadingBlock>();
  let previousHeadingLevel = 0;
  let fence: { marker: string; length: number } | undefined;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch?.[1]) {
      if (!fence) {
        fence = { marker: fenceMatch[1][0]!, length: fenceMatch[1].length };
        const blockId = `md-l${index + 1}`;
        const language = line.slice(fenceMatch[0].length).trim().split(/\s+/, 1)[0] ?? "";
        appendBlock({ id: blockId, name: `Code block ${index + 1}`, kind: "other", unitIndex: 1, box: { x: 0, y: 0, w: 0, h: 0 }, text: line, line: index + 1, endLine: index + 1, metrics: { line: index + 1, type: "fence", language } });
        if (!language) {
          anomalies.push(anomaly(
            sequence,
            "CODE_FENCE_LANGUAGE_MISSING",
            "warning",
            [blockId],
            "Code fence does not declare a language or diagram type.",
            { line: index + 1 }
          ));
        }
      } else if (fence.marker === fenceMatch[1][0] && fenceMatch[1].length >= fence.length) {
        fence = undefined;
      }
      continue;
    }
    if (fence) {
      continue;
    }

    const emptyHeading = /^(#{1,6})\s*$/.exec(line);
    if (emptyHeading?.[1]) {
      const level = emptyHeading[1].length;
      const blockId = `md-l${index + 1}`;
      const block: HeadingBlock = {
        id: blockId,
        name: `Empty heading ${index + 1}`,
        kind: "text",
        unitIndex: 1,
        box: { x: 0, y: 0, w: 0, h: 0 },
        text: line,
        line: index + 1,
        endLine: index + 1,
        headingLevel: level,
        headingId: `empty-${index + 1}`,
        metrics: { line: index + 1, headingLevel: level, type: "heading" }
      };
      appendBlock(block);
      anomalies.push(anomaly(sequence, "EMPTY_HEADING", "error", [blockId], "Heading does not contain a title.", { line: index + 1, level }));
      previousHeadingLevel = level;
      continue;
    }

    const headingMatch = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (headingMatch?.[1] && headingMatch[2]) {
      const level = headingMatch[1].length;
      const text = headingMatch[2].replace(/\s+#+\s*$/, "");
      const id = explicitId(text) ?? slug(text);
      const block: HeadingBlock = {
        id: `md-l${index + 1}`,
        name: text.replace(/\s*\{#[^}]+\}\s*$/, ""),
        kind: "text",
        unitIndex: 1,
        box: { x: 0, y: 0, w: 0, h: 0 },
        text,
        line: index + 1,
        endLine: index + 1,
        headingLevel: level,
        headingId: id,
        metrics: { line: index + 1, headingLevel: level, headingId: id }
      };
      appendBlock(block);
      headings.push(block);
      if (previousHeadingLevel > 0 && level > previousHeadingLevel + 1) {
        anomalies.push(anomaly(
          sequence,
          "HEADING_LEVEL_JUMP",
          "warning",
          [block.id],
          `Heading level jumps from ${previousHeadingLevel} to ${level}.`,
          { line: block.line, previousLevel: previousHeadingLevel, level, headingId: id }
        ));
      }
      previousHeadingLevel = level;
      const duplicate = headingIds.get(id);
      if (duplicate) {
        anomalies.push(anomaly(
          sequence,
          "DUPLICATE_HEADING_ID",
          "error",
          [duplicate.id, block.id],
          `Heading ID ${id} is duplicated.`,
          { headingId: id, firstLine: duplicate.line, secondLine: block.line }
        ));
      } else {
        headingIds.set(id, block);
      }
      continue;
    }

    if (line.trim().includes("|") && index + 1 < lines.length && !fence && isTableDelimiter(lines[index + 1] ?? "")) {
      const headerCells = cells(line);
      const delimiterCells = cells(lines[index + 1] ?? "");
      const tableId = `md-l${index + 1}`;
      appendBlock({ id: tableId, name: `Table ${index + 1}`, kind: "other", unitIndex: 1, box: { x: 0, y: 0, w: 0, h: 0 }, text: line, line: index + 1, endLine: index + 2, metrics: { line: index + 1, columns: headerCells.length, type: "table" } });
      let row = index + 2;
      while (row < lines.length && (lines[row] ?? "").trim().includes("|") && !(lines[row] ?? "").trim().startsWith("#")) {
        const rowCells = cells(lines[row] ?? "");
        if (rowCells.length !== headerCells.length) {
          anomalies.push(anomaly(
            sequence,
            "MALFORMED_TABLE",
            "error",
            [tableId],
            `Table row ${row + 1} has ${rowCells.length} cells; expected ${headerCells.length}.`,
            { line: row + 1, expectedColumns: headerCells.length, actualColumns: rowCells.length }
          ));
        }
        row += 1;
      }
      if (delimiterCells.length !== headerCells.length) {
        anomalies.push(anomaly(
          sequence,
          "MALFORMED_TABLE",
          "error",
          [tableId],
          `Table delimiter has ${delimiterCells.length} cells; expected ${headerCells.length}.`,
          { line: index + 2, expectedColumns: headerCells.length, actualColumns: delimiterCells.length }
        ));
      }
      index = row - 1;
      continue;
    }

    if (line.trim()) {
      appendBlock({ id: `md-l${index + 1}`, name: `Line ${index + 1}`, kind: "text", unitIndex: 1, box: { x: 0, y: 0, w: 0, h: 0 }, text: line, line: index + 1, endLine: index + 1, metrics: { line: index + 1, type: "paragraph" } });
    }
  }

  fence = undefined;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch?.[1]) {
      if (!fence) {
        fence = { marker: fenceMatch[1][0]!, length: fenceMatch[1].length };
      } else if (fence.marker === fenceMatch[1][0] && fenceMatch[1].length >= fence.length) {
        fence = undefined;
      }
      continue;
    }
    if (fence) {
      continue;
    }
    for (const match of line.matchAll(/\[[^\]]+\]\(#([^)\s]+)\)/g)) {
      let anchor = match[1] ?? "";
      try {
        anchor = decodeURIComponent(anchor);
      } catch {
        // Preserve malformed percent escapes so they are reported as broken anchors.
      }
      if (!headingIds.has(anchor)) {
        const target = blocks.find((block) => block.line === index + 1)?.id ?? `md-l${index + 1}`;
        anomalies.push(anomaly(
          sequence,
          "BROKEN_INTERNAL_LINK",
          "error",
          [target],
          `Internal link target #${anchor} does not exist.`,
          { line: index + 1, anchor }
        ));
      }
    }
    for (const match of line.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
      const rawTarget = (match[1] ?? "").trim().replace(/^<|>$/g, "");
      if (!rawTarget || /^(?:https?:|mailto:|tel:|#)/i.test(rawTarget)) continue;
      const targetWithoutFragment = rawTarget.split("#", 1)[0]?.split("?", 1)[0] ?? "";
      if (!targetWithoutFragment) continue;
      let decodedTarget = targetWithoutFragment;
      try {
        decodedTarget = decodeURIComponent(targetWithoutFragment);
      } catch {
        // Keep the literal target so malformed escapes are reported as missing.
      }
      const absoluteTarget = path.resolve(path.dirname(resolvedPath), decodedTarget);
      try {
        await access(absoluteTarget);
      } catch {
        const target = blocks.find((block) => block.line === index + 1)?.id ?? `md-l${index + 1}`;
        anomalies.push(anomaly(
          sequence,
          "BROKEN_RELATIVE_LINK",
          "warning",
          [target],
          `Relative link target ${rawTarget} does not exist.`,
          { line: index + 1, target: rawTarget, resolvedTarget: absoluteTarget }
        ));
      }
    }
  }

  const mermaidBlocks = extractMermaidSourceBlocks(content);
  for (const [blockIndex, block] of mermaidBlocks.entries()) {
    const fenceShape = blocks.find((shape) => shape.line === block.fenceStartLine);
    if (fenceShape) {
      fenceShape.id = block.id;
      fenceShape.name = `Mermaid block ${blockIndex + 1}`;
      fenceShape.endLine = block.sourceEndLine;
      fenceShape.text = block.content;
      fenceShape.metrics = {
        ...fenceShape.metrics,
        diagramTargetId: block.id,
        contentHash: block.contentHash,
        fenceStartLine: block.fenceStartLine,
        contentStartLine: block.contentStartLine,
        sourceEndLine: block.sourceEndLine,
        ...(block.contextHeading ? { contextHeadingLine: block.contextHeading.line, contextHeading: block.contextHeading.text } : {})
      };
    }
    const findings = scanMermaidSource(block.content, blockIndex);
    if (!block.closed) {
      sequence.value += 1;
      appendAnomaly({
        id: `md-anomaly-${sequence.value}`,
        code: "DIAG-007",
        severity: "error",
        unitIndex: 1,
        targetIds: [block.id],
        message: "Mermaid code fence is not closed.",
        evidence: { line: block.fenceStartLine, diagramTargetId: block.id, contentHash: block.contentHash, fenceStartLine: block.fenceStartLine, contentStartLine: block.contentStartLine, sourceEndLine: block.sourceEndLine, mermaidBlock: blockIndex + 1 },
        location: { line: block.fenceStartLine, column: 1, endLine: block.sourceEndLine },
        review: { disposition: "automatic", reason: "The source fence boundary is structurally invalid and can be identified deterministically." }
      });
    }
    for (const finding of findings) {
      sequence.value += 1;
      const relativeLine = finding.location?.line ?? 1;
      const sourceLine = block.contentStartLine + relativeLine - 1;
      appendAnomaly({
        ...finding,
        id: `md-anomaly-${sequence.value}`,
        unitIndex: 1,
        targetIds: [block.id],
        evidence: {
          ...finding.evidence,
          diagramTargetId: block.id,
          contentHash: block.contentHash,
          contentStartLine: block.contentStartLine,
          sourceEndLine: block.sourceEndLine,
          ...(block.contextHeading ? { contextHeadingLine: block.contextHeading.line, contextHeading: block.contextHeading.text } : {}),
          ...(typeof finding.evidence.line === "number" ? { line: block.contentStartLine + finding.evidence.line - 1 } : {}),
          ...(Array.isArray(finding.evidence.definitionLines) ? {
            definitionLines: finding.evidence.definitionLines.map((value) => typeof value === "number" ? block.contentStartLine + value - 1 : value)
          } : {}),
          fenceStartLine: block.fenceStartLine,
          mermaidBlock: blockIndex + 1
        },
        location: { line: sourceLine, column: 1, endLine: block.sourceEndLine }
      });
    }
  }

  const publicBlocks = blocks.map(({ line: _line, endLine: _endLine, ...block }) => block);
  const unit: ArtifactUnit = {
    index: 1,
    name: path.basename(resolvedPath),
    hidden: false,
    sourcePath: path.basename(resolvedPath),
    shapes: publicBlocks
  };
  const errorCount = anomalies.filter((item) => item.severity === "error").length;
  const warningCount = anomalies.filter((item) => item.severity === "warning").length;
  return {
    schemaVersion: "1.0.0",
    scanId: `docx-${randomUUID()}`,
    domain: "doc-xray",
    provider: "markdown",
    targetPath: resolvedPath,
    targetHash: createHash("sha256").update(bytes).digest("hex"),
    scannedAt: new Date().toISOString(),
    summary: { targetCount: 1, errorCount, warningCount, infoCount: anomalies.filter((item) => item.severity === "info").length },
    units: [unit],
    anomalies
  };
}
