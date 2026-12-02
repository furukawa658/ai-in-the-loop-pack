import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { XMLParser } from "fast-xml-parser";
import { strFromU8, unzipSync } from "fflate";
import type {
  ArtifactShape,
  ArtifactUnit,
  EvidenceValue,
  ScanResult,
  XrayAnomaly
} from "@ai-in-the-loop/xray-core";

export interface MarkdownScanOptions {
  maxBytes?: number;
}

export interface DocxScanOptions extends MarkdownScanOptions {
  maxArchiveEntries?: number;
  maxExpandedBytes?: number;
  maxXmlEntities?: number;
}

interface XmlNode {
  [key: string]: unknown;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: false
});

function asNode(value: unknown): XmlNode | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as XmlNode
    : undefined;
}

function asArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function child(parent: XmlNode | undefined, key: string): XmlNode | undefined {
  return asNode(parent?.[key]);
}

function attributeString(node: XmlNode | undefined, key: string, fallback = ""): string {
  const value = node?.[`@_${key}`];
  return value === undefined || value === null ? fallback : String(value);
}

function xmlText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  const node = asNode(value);
  if (typeof node?.["#text"] === "string" || typeof node?.["#text"] === "number") {
    return String(node["#text"]);
  }
  if (!node) return "";
  return Object.values(node).map((nested) => asArray(nested).map(xmlText).join("")).join("");
}

function parseXml(text: string, maxEntities: number): XmlNode {
  if (/<!DOCTYPE/i.test(text) || /<!ENTITY/i.test(text)) {
    throw new Error("DOCX XML entities and DOCTYPE declarations are not allowed.");
  }
  const entityCount = [...text.matchAll(/&(?:#\d+|#x[0-9a-f]+|[A-Za-z][A-Za-z0-9]+);/gi)].length;
  if (entityCount > maxEntities) {
    throw new Error(`DOCX XML entity limit exceeded: ${entityCount} > ${maxEntities}.`);
  }
  return asNode(xmlParser.parse(text)) ?? {};
}

function resolvePart(basePart: string, target: string): string {
  const cleaned = target.replace(/^\/+/, "");
  return path.posix.normalize(cleaned.startsWith("word/") ? cleaned : path.posix.join(path.posix.dirname(basePart), cleaned));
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
  return {
    id: `md-anomaly-${sequence.value}`,
    code,
    severity,
    unitIndex: 1,
    targetIds,
    message,
    evidence
  };
}

function relationshipMap(files: Record<string, Uint8Array>, partPath: string, maxEntities: number): Map<string, { target: string; type: string }> {
  const name = `${path.posix.dirname(partPath)}/_rels/${path.posix.basename(partPath)}.rels`;
  const bytes = files[name];
  const result = new Map<string, { target: string; type: string }>();
  if (!bytes) return result;
  const root = child(parseXml(strFromU8(bytes), maxEntities), "Relationships");
  for (const value of asArray(root?.Relationship)) {
    const relationship = asNode(value);
    const id = attributeString(relationship, "Id");
    const target = attributeString(relationship, "Target");
    const type = attributeString(relationship, "Type");
    if (id && target) result.set(id, { target: resolvePart(partPath, target), type });
  }
  return result;
}

function docxText(node: XmlNode | undefined): string {
  return asArray(node?.["w:t"]).map(xmlText).join("");
}

function collectParagraphs(root: XmlNode | undefined, prefix: string, unitIndex: number): ArtifactShape[] {
  const output: ArtifactShape[] = [];
  let paragraph = 0;
  const visit = (node: XmlNode | undefined): void => {
    if (!node) return;
    for (const value of asArray(node["w:p"])) {
      paragraph += 1;
      const paragraphNode = asNode(value);
      output.push({
        id: `${prefix}-p${paragraph}`,
        name: `Paragraph ${paragraph}`,
        kind: "text",
        unitIndex,
        box: { x: 0, y: 0, w: 0, h: 0 },
        text: docxText(paragraphNode),
        metrics: { part: prefix, paragraph, type: "paragraph" }
      });
    }
    for (const [key, nested] of Object.entries(node)) {
      if (key !== "w:p") for (const item of asArray(nested)) visit(asNode(item));
    }
  };
  visit(root);
  return output;
}

function collectTables(root: XmlNode | undefined, unitIndex: number): ArtifactShape[] {
  let index = 0;
  return asArray(child(root, "w:body")?.["w:tbl"]).map((value) => {
    index += 1;
    const table = asNode(value);
    return {
      id: `docx-table${index}`,
      name: `Table ${index}`,
      kind: "other",
      unitIndex,
      box: { x: 0, y: 0, w: 0, h: 0 },
      text: xmlText(table),
      metrics: { table: index, rows: asArray(table?.["w:tr"]).length, type: "table" }
    };
  });
}

function collectImages(root: XmlNode | undefined, relationships: Map<string, { target: string; type: string }>, unitIndex: number): ArtifactShape[] {
  const images: ArtifactShape[] = [];
  const visit = (node: XmlNode | undefined): void => {
    if (!node) return;
    for (const [key, value] of Object.entries(node)) {
      if (key.endsWith(":blip") || key === "a:blip") {
        for (const raw of asArray(value)) {
          const blip = asNode(raw);
          const relationshipId = attributeString(blip, "r:embed");
          const imageIndex = images.length + 1;
          images.push({
            id: `docx-image${imageIndex}`,
            name: `Image ${imageIndex}`,
            kind: "image",
            unitIndex,
            box: { x: 0, y: 0, w: 0, h: 0 },
            text: undefined,
            metrics: { relationshipId, target: relationships.get(relationshipId)?.target ?? "", type: "image" }
          });
        }
      }
      for (const nested of asArray(value)) visit(asNode(nested));
    }
  };
  visit(root);
  return images;
}

function numberingIds(files: Record<string, Uint8Array>, maxEntities: number): Set<string> {
  const result = new Set<string>();
  const bytes = files["word/numbering.xml"];
  if (!bytes) return result;
  const root = child(parseXml(strFromU8(bytes), maxEntities), "w:numbering");
  for (const value of asArray(root?.["w:num"])) {
    const id = attributeString(asNode(value), "w:numId");
    if (id) result.add(id);
  }
  return result;
}

export async function scanDocx(targetPath: string, options: DocxScanOptions = {}): Promise<ScanResult> {
  const resolvedPath = path.resolve(targetPath);
  const bytes = await readFile(resolvedPath);
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  if (bytes.byteLength > maxBytes) throw new Error(`DOCX size ${bytes.byteLength} exceeds the ${maxBytes}-byte size limit.`);
  const maxEntries = options.maxArchiveEntries ?? 2_000;
  const maxExpandedBytes = options.maxExpandedBytes ?? 50 * 1024 * 1024;
  const maxEntities = options.maxXmlEntities ?? 1_000;
  const files = unzipSync(bytes) as Record<string, Uint8Array>;
  const entries = Object.entries(files);
  if (entries.length > maxEntries) throw new Error(`DOCX archive entry limit exceeded: ${entries.length} > ${maxEntries}.`);
  const expandedBytes = entries.reduce((sum, [, entry]) => sum + entry.byteLength, 0);
  if (expandedBytes > maxExpandedBytes) throw new Error(`DOCX expanded byte limit exceeded: ${expandedBytes} > ${maxExpandedBytes}.`);
  const documentBytes = files["word/document.xml"];
  if (!documentBytes) throw new Error("Invalid DOCX: word/document.xml is missing.");

  const document = child(parseXml(strFromU8(documentBytes), maxEntities), "w:document");
  const relationships = relationshipMap(files, "word/document.xml", maxEntities);
  const validNumbering = numberingIds(files, maxEntities);
  const shapes: ArtifactShape[] = [];
  const anomalies: XrayAnomaly[] = [];
  let sequence = 0;
  const addAnomaly = (code: string, targetIds: string[], message: string, evidence: Record<string, EvidenceValue>): void => {
    anomalies.push({ id: `docx-${code.toLowerCase()}-${++sequence}`, code, severity: "error", unitIndex: 1, targetIds, message, evidence });
  };

  const body = child(document, "w:body");
  shapes.push(...collectParagraphs(body, "docx", 1));
  shapes.push(...collectTables(document, 1));
  shapes.push(...collectImages(document, relationships, 1));

  for (const [id, relationship] of relationships) {
    if (!files[relationship.target]) {
      addAnomaly("BROKEN_RELATIONSHIP", [], `Relationship ${id} points to missing part ${relationship.target}.`, { relationshipId: id, target: relationship.target, relationshipType: relationship.type });
    }
  }
  const referencedIds = new Set<string>();
  const visit = (node: XmlNode | undefined): void => {
    if (!node) return;
    for (const value of asArray(node["w:numId"])) {
      const id = attributeString(asNode(value), "w:val");
      if (id) referencedIds.add(id);
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "w:headerReference" || key === "w:footerReference") {
        for (const reference of asArray(value)) {
          const relationId = attributeString(asNode(reference), "r:id");
          const kind = key === "w:headerReference" ? "header" : "footer";
          const identity = `${kind}${attributeString(asNode(reference), "w:type", "default")}`;
          const target = relationships.get(relationId)?.target;
          const shapeIndex = shapes.filter((shape) => shape.metrics?.type === kind).length + 1;
          shapes.push({
            id: `docx-${kind}${shapeIndex}`,
            name: `${kind} ${shapeIndex}`,
            kind: "other",
            unitIndex: 1,
            box: { x: 0, y: 0, w: 0, h: 0 },
            text: target && files[target] ? xmlText(parseXml(strFromU8(files[target]), maxEntities)) : undefined,
            metrics: { type: kind, identity, relationshipId: relationId, target: target ?? "" }
          });
          if (!relationId || !target || !files[target]) {
            addAnomaly("BROKEN_RELATIONSHIP", [`docx-${kind}${shapeIndex}`], `The ${kind} reference ${relationId || "(missing)"} cannot be resolved.`, { relationshipId: relationId, target: target ?? "", kind });
          }
        }
      }
      for (const nested of asArray(value)) visit(asNode(nested));
    }
  };
  visit(body);
  for (const id of referencedIds) {
    if (!validNumbering.has(id)) addAnomaly("INVALID_NUMBERING_REFERENCE", [], `Numbering ID ${id} is not defined in word/numbering.xml.`, { numberingId: id });
  }

  const section = child(body, "w:sectPr");
  if (section) shapes.push({ id: "docx-section1", name: "Section 1", kind: "other", unitIndex: 1, box: { x: 0, y: 0, w: 0, h: 0 }, metrics: { type: "section", pageStart: attributeString(child(section, "w:pgNumType"), "w:start") } });
  const unit: ArtifactUnit = { index: 1, name: path.basename(resolvedPath), hidden: false, sourcePath: "word/document.xml", shapes };
  const errorCount = anomalies.length;
  return {
    schemaVersion: "1.0.0",
    scanId: `docx-${randomUUID()}`,
    domain: "doc-xray",
    provider: "openxml-docx",
    targetPath: resolvedPath,
    targetHash: createHash("sha256").update(bytes).digest("hex"),
    scannedAt: new Date().toISOString(),
    summary: { targetCount: 1, errorCount, warningCount: 0, infoCount: 0 },
    units: [unit],
    anomalies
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
  const bytes = await readFile(resolvedPath);
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  if (bytes.byteLength > maxBytes) {
    throw new Error(`Markdown size ${bytes.byteLength} exceeds the ${maxBytes}-byte size limit.`);
  }
  const content = bytes.toString("utf8");
  const lines = content.replace(/^\uFEFF/, "").split(/\r?\n/);
  const blocks: BlockShape[] = [];
  const headings: HeadingBlock[] = [];
  const anomalies: XrayAnomaly[] = [];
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
        blocks.push({ id: `md-l${index + 1}`, name: `Code block ${index + 1}`, kind: "other", unitIndex: 1, box: { x: 0, y: 0, w: 0, h: 0 }, text: line, line: index + 1, endLine: index + 1, metrics: { line: index + 1, type: "fence" } });
      } else if (fence.marker === fenceMatch[1][0] && fenceMatch[1].length >= fence.length) {
        fence = undefined;
      }
      continue;
    }
    if (fence) {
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
      blocks.push(block);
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
      blocks.push({ id: tableId, name: `Table ${index + 1}`, kind: "other", unitIndex: 1, box: { x: 0, y: 0, w: 0, h: 0 }, text: line, line: index + 1, endLine: index + 2, metrics: { line: index + 1, columns: headerCells.length, type: "table" } });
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
      blocks.push({ id: `md-l${index + 1}`, name: `Line ${index + 1}`, kind: "text", unitIndex: 1, box: { x: 0, y: 0, w: 0, h: 0 }, text: line, line: index + 1, endLine: index + 1, metrics: { line: index + 1, type: "paragraph" } });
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
      const anchor = decodeURIComponent(match[1] ?? "");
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
    summary: { targetCount: 1, errorCount, warningCount, infoCount: 0 },
    units: [unit],
    anomalies
  };
}
