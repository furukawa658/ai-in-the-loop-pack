import { createHash } from "node:crypto";
import path from "node:path";
import type { ArtifactShape, ScanResult } from "@ai-in-the-loop/xray-core";
import { readBoundedDocument, scanDocument } from "./scanner.js";

const DEFAULT_MAX_CHARS = 24_000;
const DEFAULT_REREAD_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_BLOCKS = 200;
const MAX_BLOCK_NAME_CHARS = 256;
const MAX_METRIC_CHARS = 256;

type SliceContent = Pick<DocumentSlice, "sourceRange" | "text" | "blocks" | "references"> & {
  metadataTruncated: boolean;
};

export interface ReadSliceOptions {
  expectedTargetHash?: string;
  maxChars?: number;
  maxBlocks?: number;
  resolveReferences?: boolean;
}

export interface SliceBlock {
  id: string;
  kind: ArtifactShape["kind"];
  name: string;
  text?: string;
  metrics?: ArtifactShape["metrics"];
}

export interface DocumentSlice {
  schemaVersion: "1.0.0";
  targetPath: string;
  targetHash: string;
  provider: string;
  blockId: string;
  sourceRange: { startLine?: number; endLine?: number; part?: string };
  text: string;
  blocks: SliceBlock[];
  references: SliceBlock[];
  truncated: boolean;
}

function shapeResult(scan: ScanResult, blockId: string): { block: ArtifactShape; shapes: ArtifactShape[] } {
  const shapes = scan.units.flatMap((unit) => unit.shapes);
  const block = shapes.find((shape) => shape.id === blockId);
  if (!block) throw new Error(`Document block not found: ${blockId}. Run docx_scan to refresh block IDs.`);
  return { block, shapes };
}

function truncateCharacters(value: string, limit: number): { value: string; truncated: boolean } {
  const characters = Array.from(value);
  return {
    value: characters.slice(0, limit).join(""),
    truncated: characters.length > limit
  };
}

function publicBlock(shape: ArtifactShape): { block: SliceBlock; truncated: boolean } {
  const name = truncateCharacters(shape.name, MAX_BLOCK_NAME_CHARS);
  let metricsTruncated = false;
  const metrics = shape.metrics === undefined ? undefined : Object.fromEntries(
    Object.entries(shape.metrics).map(([key, value]) => {
      if (typeof value !== "string") return [key, value];
      const truncatedValue = truncateCharacters(value, MAX_METRIC_CHARS);
      metricsTruncated ||= truncatedValue.truncated;
      return [key, truncatedValue.value];
    })
  );
  return {
    block: {
      id: shape.id,
      kind: shape.kind,
      name: name.value,
      ...(metrics !== undefined ? { metrics } : {})
    },
    truncated: name.truncated || metricsTruncated
  };
}

function publicBlocks(shapes: ArtifactShape[]): { blocks: SliceBlock[]; truncated: boolean } {
  const values = shapes.map(publicBlock);
  return { blocks: values.map((value) => value.block), truncated: values.some((value) => value.truncated) };
}

function numericMetric(block: ArtifactShape, name: string): number | undefined {
  const value = block.metrics?.[name];
  return typeof value === "number" ? value : undefined;
}

function stringMetric(block: ArtifactShape, name: string): string | undefined {
  const value = block.metrics?.[name];
  return typeof value === "string" ? value : undefined;
}

function markdownSlice(
  source: string,
  scan: ScanResult,
  block: ArtifactShape,
  shapes: ArtifactShape[],
  resolveReferences: boolean
): SliceContent {
  const lines = source.split(/\r?\n/);
  const startLine = numericMetric(block, "line") ?? numericMetric(block, "fenceStartLine");
  if (!startLine) throw new Error(`Block ${block.id} does not expose a Markdown source location.`);

  const headingLevel = numericMetric(block, "headingLevel");
  let endLine: number;
  if (headingLevel !== undefined) {
    const nextHeading = shapes.find((candidate) => {
      const candidateLine = numericMetric(candidate, "line");
      const candidateLevel = numericMetric(candidate, "headingLevel");
      return candidateLine !== undefined
        && candidateLine > startLine
        && candidateLevel !== undefined
        && candidateLevel <= headingLevel;
    });
    endLine = (nextHeading && numericMetric(nextHeading, "line")! - 1) || lines.length;
  } else {
    const nextBlock = shapes.find((candidate) => {
      const candidateLine = numericMetric(candidate, "line") ?? numericMetric(candidate, "fenceStartLine");
      return candidateLine !== undefined && candidateLine > startLine;
    });
    endLine = numericMetric(block, "sourceEndLine")
      ?? (nextBlock ? (numericMetric(nextBlock, "line") ?? numericMetric(nextBlock, "fenceStartLine")!) - 1 : lines.length);
  }

  const slicedShapes = shapes.filter((candidate) => {
    const line = numericMetric(candidate, "line") ?? numericMetric(candidate, "fenceStartLine");
    return line !== undefined && line >= startLine && line <= endLine;
  });
  const text = lines.slice(startLine - 1, endLine).join("\n");
  const references: ArtifactShape[] = [];
  if (resolveReferences) {
    const headingById = new Map(shapes.flatMap((candidate) => {
      const headingId = stringMetric(candidate, "headingId");
      return headingId ? [[headingId, candidate] as const] : [];
    }));
    for (const match of text.matchAll(/\[[^\]]+\]\(#([^\s)]+)\)/g)) {
      let anchor = match[1] ?? "";
      try { anchor = decodeURIComponent(anchor); } catch { /* retain literal anchor */ }
      const target = headingById.get(anchor);
      if (target && target.id !== block.id && !references.some((item) => item.id === target.id)) references.push(target);
    }
  }
  const blocks = publicBlocks(slicedShapes);
  const resolvedReferences = publicBlocks(references);
  return {
    sourceRange: { startLine, endLine },
    text,
    blocks: blocks.blocks,
    references: resolvedReferences.blocks,
    metadataTruncated: blocks.truncated || resolvedReferences.truncated
  };
}

function docxSlice(
  scan: ScanResult,
  block: ArtifactShape,
  shapes: ArtifactShape[],
  resolveReferences: boolean
): SliceContent {
  const relationshipId = block.metrics?.relationshipId;
  const references = resolveReferences && relationshipId
    ? shapes.filter((candidate) => candidate.id !== block.id && candidate.metrics?.relationshipId === relationshipId)
    : [];
  const targetPart = stringMetric(block, "target");
  const sourcePart = targetPart || scan.units.find((unit) => unit.shapes.some((shape) => shape.id === block.id))?.sourcePath;
  const boundedPart = truncateCharacters(sourcePart ?? "", MAX_METRIC_CHARS);
  const selected = publicBlocks([block]);
  const resolvedReferences = publicBlocks(references);
  return {
    sourceRange: { part: boundedPart.value || undefined },
    text: block.text ?? "",
    blocks: selected.blocks,
    references: resolvedReferences.blocks,
    metadataTruncated: boundedPart.truncated || selected.truncated || resolvedReferences.truncated
  };
}

export async function readDocumentSlice(targetPath: string, blockId: string, options: ReadSliceOptions = {}): Promise<DocumentSlice> {
  const resolvedPath = path.resolve(targetPath);
  const maxChars = options.maxChars ?? DEFAULT_MAX_CHARS;
  const maxBlocks = options.maxBlocks ?? DEFAULT_MAX_BLOCKS;
  if (!Number.isInteger(maxChars) || maxChars <= 0) throw new Error("maxChars must be a positive integer.");
  if (!Number.isInteger(maxBlocks) || maxBlocks <= 0) throw new Error("maxBlocks must be a positive integer.");
  if (options.expectedTargetHash !== undefined && !/^[0-9a-f]{64}$/i.test(options.expectedTargetHash)) {
    throw new Error("expectedTargetHash must be a SHA-256 hexadecimal string.");
  }
  const expectedTargetHash = options.expectedTargetHash?.toLowerCase();
  const scan = await scanDocument(resolvedPath);
  if (expectedTargetHash !== undefined && expectedTargetHash !== scan.targetHash) {
    throw new Error(`CONFLICT: target changed since the supplied hash for ${resolvedPath}.`);
  }
  const { block, shapes } = shapeResult(scan, blockId);
  const sourceBytes = await readBoundedDocument(resolvedPath, DEFAULT_REREAD_MAX_BYTES);
  const sourceHash = createHash("sha256").update(sourceBytes).digest("hex");
  if (sourceHash !== scan.targetHash) {
    throw new Error(`CONFLICT: target changed while reading ${resolvedPath}. Run docx_scan again.`);
  }
  const sliced = scan.provider === "markdown"
    ? markdownSlice(sourceBytes.toString("utf8"), scan, block, shapes, options.resolveReferences ?? false)
    : docxSlice(scan, block, shapes, options.resolveReferences ?? false);
  const text = truncateCharacters(sliced.text, maxChars);
  return {
    schemaVersion: "1.0.0",
    targetPath: resolvedPath,
    targetHash: scan.targetHash,
    provider: scan.provider,
    blockId,
    sourceRange: sliced.sourceRange,
    text: text.value,
    blocks: sliced.blocks.slice(0, maxBlocks),
    references: sliced.references.slice(0, maxBlocks),
    truncated: text.truncated || sliced.metadataTruncated || sliced.blocks.length > maxBlocks || sliced.references.length > maxBlocks
  };
}
