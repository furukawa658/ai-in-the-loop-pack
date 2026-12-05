import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { XMLParser } from "fast-xml-parser";
import { strFromU8, unzipSync } from "fflate";
import type {
  ArtifactShape,
  ArtifactUnit,
  EvidenceValue,
  NormalizedBox,
  ScanResult,
  XrayAnomaly
} from "@ai-in-the-loop/xray-core";

interface XmlNode {
  [key: string]: unknown;
}

interface GroupTransform {
  x: number;
  y: number;
  w: number;
  h: number;
  chX: number;
  chY: number;
  chW: number;
  chH: number;
  groupPath: string[];
}

interface ParentGroup {
  id: string;
  name: string;
  box: NormalizedBox;
  transform: GroupTransform;
}

interface InternalShape extends ArtifactShape {
  xEmu: number;
  yEmu: number;
  wEmu: number;
  hEmu: number;
  fontSizePt: number;
  estimatedLinesNeeded: number;
  capacityLines: number;
  parentGroup?: ParentGroup;
}

interface SlideEntry {
  slideIndex: number;
  xmlPath: string;
  relationshipId: string;
  slideId: string;
  hidden: boolean;
}

export interface ScanOptions {
  includeHidden?: boolean;
  safeMargin?: {
    left: number;
    right: number;
    top: number;
    bottom: number;
  };
}

const EMU_PER_POINT = 12_700;
const ROUND_SCALE = 10_000;
const DEFAULT_MARGIN = {
  left: 0.05,
  right: 0.05,
  top: 0.06,
  bottom: 0.07
};

const parser = new XMLParser({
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
  if (value === undefined || value === null) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

function child(parent: XmlNode | undefined, key: string): XmlNode | undefined {
  return asNode(parent?.[key]);
}

function attributeNumber(node: XmlNode | undefined, key: string, fallback = 0): number {
  const raw = node?.[`@_${key}`];
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

function attributeString(node: XmlNode | undefined, key: string, fallback = ""): string {
  const raw = node?.[`@_${key}`];
  return raw === undefined || raw === null ? fallback : String(raw);
}

function round4(value: number): number {
  return Math.round(value * ROUND_SCALE) / ROUND_SCALE;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function nodeText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") {
    return String(value);
  }
  const node = asNode(value);
  return node && (typeof node["#text"] === "string" || typeof node["#text"] === "number")
    ? String(node["#text"])
    : "";
}

function weightedTextLength(value: string): number {
  let units = 0;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    const isWide = code >= 0x1100 && (
      code <= 0x115f
      || code === 0x2329
      || code === 0x232a
      || (code >= 0x2e80 && code <= 0x303e)
      || (code >= 0x3040 && code <= 0xa4cf)
      || (code >= 0xac00 && code <= 0xd7a3)
      || (code >= 0xf900 && code <= 0xfaff)
      || (code >= 0xfe10 && code <= 0xfe6f)
      || (code >= 0xff00 && code <= 0xff60)
      || (code >= 0xffe0 && code <= 0xffe6)
    );
    units += isWide ? 1 : 0.55;
  }
  return units;
}

function extractParagraphInfo(paragraph: XmlNode): { text: string; maxFontPt: number } {
  let text = "";
  let maxFontPt = 0;

  const endParagraph = child(paragraph, "a:endParaRPr");
  const endSize = attributeNumber(endParagraph, "sz");
  if (endSize > 0) {
    maxFontPt = Math.max(maxFontPt, endSize / 100);
  }

  for (const runValue of asArray(paragraph["a:r"])) {
    const run = asNode(runValue);
    const size = attributeNumber(child(run, "a:rPr"), "sz");
    if (size > 0) {
      maxFontPt = Math.max(maxFontPt, size / 100);
    }
    text += nodeText(run?.["a:t"]);
  }

  for (const fieldValue of asArray(paragraph["a:fld"])) {
    const field = asNode(fieldValue);
    text += nodeText(field?.["a:t"]);
  }

  if (asArray(paragraph["a:br"]).length > 0) {
    text += "\n";
  }

  return { text, maxFontPt };
}

function parseXml(xml: string): XmlNode {
  return asNode(parser.parse(xml)) ?? {};
}

function readZipText(files: Record<string, Uint8Array>, entryPath: string): string {
  const data = files[entryPath];
  if (!data) {
    throw new Error(`Invalid PPTX: missing ${entryPath}`);
  }
  return strFromU8(data);
}

function resolveZipTarget(base: string, target: string): string {
  const cleaned = target.replace(/^\/+/, "");
  if (cleaned.startsWith("ppt/")) {
    return path.posix.normalize(cleaned);
  }
  return path.posix.normalize(path.posix.join(base, cleaned));
}

function isHiddenSlide(slideXml: XmlNode): boolean {
  const slide = child(slideXml, "p:sld");
  const value = slide?.["@_show"];
  if (value === undefined || value === null) {
    return false;
  }
  if (typeof value === "boolean") {
    return !value;
  }
  const normalized = String(value).toLowerCase();
  return normalized === "0" || normalized === "false";
}

async function resolveSlides(files: Record<string, Uint8Array>, presentation: XmlNode): Promise<SlideEntry[]> {
  const relationshipsText = readZipText(files, "ppt/_rels/presentation.xml.rels");
  const relationshipsXml = parseXml(relationshipsText);
  const relationships = asArray(child(relationshipsXml, "Relationships")?.Relationship);
  const relationTargets = new Map<string, string>();

  for (const relationValue of relationships) {
    const relation = asNode(relationValue);
    const id = attributeString(relation, "Id");
    const target = attributeString(relation, "Target");
    if (id && target) {
      relationTargets.set(id, resolveZipTarget("ppt", target));
    }
  }

  const presentationRoot = child(presentation, "p:presentation");
  const slideIdList = child(presentationRoot, "p:sldIdLst");
  const slideIds = asArray(slideIdList?.["p:sldId"]);
  const entries: SlideEntry[] = [];

  for (const slideIdValue of slideIds) {
    const slideIdNode = asNode(slideIdValue);
    const relationshipId = attributeString(slideIdNode, "r:id");
    const xmlPath = relationTargets.get(relationshipId);
    if (!xmlPath) {
      throw new Error(`Invalid PPTX: relationship ${relationshipId || "(missing)"} has no slide target`);
    }
    if (!files[xmlPath]) {
      throw new Error(`Invalid PPTX: relationship ${relationshipId} points to missing ${xmlPath}`);
    }
    const slideXml = parseXml(readZipText(files, xmlPath));
    const hidden = isHiddenSlide(slideXml);
    entries.push({
      slideIndex: entries.length + 1,
      xmlPath,
      relationshipId,
      slideId: attributeString(slideIdNode, "id"),
      hidden
    });
  }

  return entries;
}

function transformRoot(): GroupTransform {
  return {
    x: 0,
    y: 0,
    w: 0,
    h: 0,
    chX: 0,
    chY: 0,
    chW: 1,
    chH: 1,
    groupPath: []
  };
}

function childToSlide(context: GroupTransform, x: number, y: number, w: number, h: number): { x: number; y: number; w: number; h: number } {
  if (context.groupPath.length === 0) {
    return { x, y, w, h };
  }

  const relativeX = (x - context.chX) / context.chW;
  const relativeY = (y - context.chY) / context.chH;
  const relativeW = w / context.chW;
  const relativeH = h / context.chH;
  return {
    x: context.x + relativeX * context.w,
    y: context.y + relativeY * context.h,
    w: relativeW * context.w,
    h: relativeH * context.h
  };
}

function groupTransform(parent: GroupTransform, group: XmlNode, groupRawId: string): GroupTransform | undefined {
  const xfrm = child(child(group, "p:grpSpPr"), "a:xfrm");
  const off = child(xfrm, "a:off");
  const ext = child(xfrm, "a:ext");
  if (!off || !ext) {
    return undefined;
  }

  const local = {
    x: attributeNumber(off, "x"),
    y: attributeNumber(off, "y"),
    w: attributeNumber(ext, "cx"),
    h: attributeNumber(ext, "cy")
  };
  if (local.w <= 0 || local.h <= 0) {
    return undefined;
  }

  const chOff = child(xfrm, "a:chOff");
  const chExt = child(xfrm, "a:chExt");
  const mapped = childToSlide(parent, local.x, local.y, local.w, local.h);
  return {
    ...mapped,
    chX: attributeNumber(chOff, "x", local.x),
    chY: attributeNumber(chOff, "y", local.y),
    chW: attributeNumber(chExt, "cx", local.w) || local.w,
    chH: attributeNumber(chExt, "cy", local.h) || local.h,
    groupPath: [...parent.groupPath, groupRawId]
  };
}

function textMetrics(shape: XmlNode): { text: string; paragraphs: number; fontSizePt: number } {
  const paragraphs = asArray(child(child(shape, "p:txBody"), "a:p"));
  const lines: string[] = [];
  let maxFontPt = 0;

  for (const paragraphValue of paragraphs) {
    const paragraph = asNode(paragraphValue);
    if (!paragraph) {
      continue;
    }
    const info = extractParagraphInfo(paragraph);
    lines.push(info.text);
    maxFontPt = Math.max(maxFontPt, info.maxFontPt);
  }

  return {
    text: lines.join("\n").trim(),
    paragraphs: Math.max(1, paragraphs.length),
    fontSizePt: maxFontPt > 0 ? maxFontPt : 14
  };
}

function createShape(
  shapeNode: XmlNode,
  slideIndex: number,
  canvasWidth: number,
  canvasHeight: number,
  context: GroupTransform,
  parentGroup: ParentGroup | undefined,
  sequence: number
): InternalShape | undefined {
  const cNvPr = child(child(shapeNode, "p:nvSpPr"), "p:cNvPr");
  const rawId = attributeString(cNvPr, "id", String(sequence));
  const name = attributeString(cNvPr, "name", `Shape_${rawId}`);
  const xfrm = child(child(shapeNode, "p:spPr"), "a:xfrm");
  const off = child(xfrm, "a:off");
  const ext = child(xfrm, "a:ext");
  if (!off || !ext) {
    return undefined;
  }

  const localX = attributeNumber(off, "x");
  const localY = attributeNumber(off, "y");
  const localW = attributeNumber(ext, "cx");
  const localH = attributeNumber(ext, "cy");
  if (localW <= 0 || localH <= 0) {
    return undefined;
  }

  const global = childToSlide(context, localX, localY, localW, localH);
  const bodyPr = child(child(shapeNode, "p:txBody"), "a:bodyPr");
  const leftInset = attributeNumber(bodyPr, "lIns", localW * 0.02);
  const rightInset = attributeNumber(bodyPr, "rIns", localW * 0.02);
  const topInset = attributeNumber(bodyPr, "tIns", localH * 0.02);
  const bottomInset = attributeNumber(bodyPr, "bIns", localH * 0.02);
  const text = textMetrics(shapeNode);
  const kind = text.text.length > 0 ? "text" : "shape";
  const innerWidth = Math.max(1, global.w - leftInset - rightInset);
  const innerHeight = Math.max(1, global.h - topInset - bottomInset);
  const lineHeight = Math.max(1, text.fontSizePt * EMU_PER_POINT * 1.25);
  const capacityLines = Math.max(1, Math.floor(innerHeight / lineHeight));
  const charsPerLine = Math.max(6, innerWidth / (text.fontSizePt * EMU_PER_POINT * 0.9));
  const estimatedLinesNeeded = text.text.length === 0
    ? 0
    : text.text.split("\n").reduce(
        (sum, line) => sum + Math.max(1, Math.ceil(weightedTextLength(line) / Math.max(charsPerLine, 1))),
        0
      );

  const normalized: NormalizedBox = {
    x: round4(global.x / canvasWidth),
    y: round4(global.y / canvasHeight),
    w: round4(global.w / canvasWidth),
    h: round4(global.h / canvasHeight)
  };
  normalized.right = round4(normalized.x + normalized.w);
  normalized.bottom = round4(normalized.y + normalized.h);

  const groupPath = context.groupPath;
  const id = groupPath.length > 0
    ? `s${slideIndex}-g${groupPath.join(".")}-sh${rawId}`
    : `s${slideIndex}-sh${rawId}`;

  return {
    id,
    name,
    kind,
    unitIndex: slideIndex,
    box: normalized,
    text: text.text,
    groupPath,
    metrics: {
      charCount: text.text.length,
      paragraphCount: text.paragraphs,
      fontSizePt: round4(text.fontSizePt),
      estimatedLinesNeeded,
      capacityLines,
      ...(parentGroup ? {
        localXEmu: localX,
        localYEmu: localY,
        localWEmu: localW,
        localHEmu: localH,
        groupXEmu: parentGroup.transform.x,
        groupYEmu: parentGroup.transform.y,
        groupWEmu: parentGroup.transform.w,
        groupHEmu: parentGroup.transform.h,
        groupChXEmu: parentGroup.transform.chX,
        groupChYEmu: parentGroup.transform.chY,
        groupChWEmu: parentGroup.transform.chW,
        groupChHEmu: parentGroup.transform.chH,
        parentGroupId: parentGroup.id
      } : {})
    },
    xEmu: global.x,
    yEmu: global.y,
    wEmu: global.w,
    hEmu: global.h,
    fontSizePt: text.fontSizePt,
    estimatedLinesNeeded,
    capacityLines,
    parentGroup
  };
}

function collectShapes(
  container: XmlNode | undefined,
  slideIndex: number,
  canvasWidth: number,
  canvasHeight: number,
  context: GroupTransform,
  parentGroup: ParentGroup | undefined,
  output: InternalShape[],
  sequence: { value: number }
): void {
  for (const shapeValue of asArray(container?.["p:sp"])) {
    const shape = asNode(shapeValue);
    if (!shape) {
      continue;
    }
    sequence.value += 1;
    const built = createShape(shape, slideIndex, canvasWidth, canvasHeight, context, parentGroup, sequence.value);
    if (built) {
      output.push(built);
    }
  }

  for (const groupValue of asArray(container?.["p:grpSp"])) {
    const group = asNode(groupValue);
    if (!group) {
      continue;
    }
    const cNvPr = child(child(group, "p:nvGrpSpPr"), "p:cNvPr");
    const rawId = attributeString(cNvPr, "id", `group-${sequence.value + 1}`);
    const name = attributeString(cNvPr, "name", `Group_${rawId}`);
    const nextContext = groupTransform(context, group, rawId);
    if (!nextContext) {
      continue;
    }
    const groupBox: NormalizedBox = {
      x: round4(nextContext.x / canvasWidth),
      y: round4(nextContext.y / canvasHeight),
      w: round4(nextContext.w / canvasWidth),
      h: round4(nextContext.h / canvasHeight)
    };
    groupBox.right = round4(groupBox.x + groupBox.w);
    groupBox.bottom = round4(groupBox.y + groupBox.h);
    const nextParent: ParentGroup = {
      id: `s${slideIndex}-grp${nextContext.groupPath.join(".")}`,
      name,
      box: groupBox,
      transform: nextContext
    };
    collectShapes(group, slideIndex, canvasWidth, canvasHeight, nextContext, nextParent, output, sequence);
  }
}

function contains(outer: NormalizedBox, inner: NormalizedBox): boolean {
  return outer.x <= inner.x
    && outer.y <= inner.y
    && (outer.right ?? outer.x + outer.w) >= (inner.right ?? inner.x + inner.w)
    && (outer.bottom ?? outer.y + outer.h) >= (inner.bottom ?? inner.y + inner.h);
}

function intersection(left: NormalizedBox, right: NormalizedBox): NormalizedBox | undefined {
  const x = Math.max(left.x, right.x);
  const y = Math.max(left.y, right.y);
  const rightEdge = Math.min(left.right ?? left.x + left.w, right.right ?? right.x + right.w);
  const bottomEdge = Math.min(left.bottom ?? left.y + left.h, right.bottom ?? right.y + right.h);
  const w = rightEdge - x;
  const h = bottomEdge - y;
  if (w <= 0 || h <= 0) {
    return undefined;
  }
  return { x: round4(x), y: round4(y), w: round4(w), h: round4(h), right: round4(rightEdge), bottom: round4(bottomEdge) };
}

function compactRegion(box: NormalizedBox): NormalizedBox {
  const x = clamp01(box.x);
  const y = clamp01(box.y);
  return {
    x: round4(x),
    y: round4(y),
    w: round4(Math.max(0, Math.min(1 - x, box.w))),
    h: round4(Math.max(0, Math.min(1 - y, box.h)))
  };
}

function evidenceNumber(shape: InternalShape): Record<string, EvidenceValue> {
  return {
    shapeName: shape.name,
    charCount: shape.text?.length ?? 0,
    fontSizePt: shape.fontSizePt,
    estimatedLinesNeeded: shape.estimatedLinesNeeded,
    capacityLines: shape.capacityLines
  };
}

function detectAnomalies(
  slideIndex: number,
  shapes: InternalShape[],
  margin: NonNullable<ScanOptions["safeMargin"]>
): XrayAnomaly[] {
  const anomalies: XrayAnomaly[] = [];
  let sequence = 0;
  const nextId = (code: string): string => `${slideIndex}-${code.toLowerCase()}-${++sequence}`;

  for (const shape of shapes) {
    if (shape.estimatedLinesNeeded > shape.capacityLines) {
      anomalies.push({
        id: nextId("TEXT_BOX_OVERFLOW_ESTIMATED"),
        code: "TEXT_BOX_OVERFLOW_ESTIMATED",
        severity: "error",
        unitIndex: slideIndex,
        targetIds: [shape.id],
        message: `${shape.name} needs about ${shape.estimatedLinesNeeded} lines but the box holds about ${shape.capacityLines}.`,
        evidence: evidenceNumber(shape),
        region: compactRegion(shape.box)
      });
    } else if (shape.estimatedLinesNeeded >= Math.floor(shape.capacityLines * 0.85)) {
      anomalies.push({
        id: nextId("TEXT_BOX_TIGHT"),
        code: "TEXT_BOX_TIGHT",
        severity: "warning",
        unitIndex: slideIndex,
        targetIds: [shape.id],
        message: `${shape.name} is close to its estimated text capacity.`,
        evidence: evidenceNumber(shape),
        region: compactRegion(shape.box)
      });
    }

    const offCanvas = shape.box.x < 0
      || shape.box.y < 0
      || (shape.box.right ?? shape.box.x + shape.box.w) > 1
      || (shape.box.bottom ?? shape.box.y + shape.box.h) > 1;
    const marginViolation = shape.box.x < margin.left
      || shape.box.y < margin.top
      || (shape.box.right ?? shape.box.x + shape.box.w) > 1 - margin.right
      || (shape.box.bottom ?? shape.box.y + shape.box.h) > 1 - margin.bottom;
    const area = shape.box.w * shape.box.h;
    if ((offCanvas || marginViolation) && area < 0.7) {
      anomalies.push({
        id: nextId("SAFE_MARGIN_VIOLATION"),
        code: "SAFE_MARGIN_VIOLATION",
        severity: offCanvas ? "error" : "warning",
        unitIndex: slideIndex,
        targetIds: [shape.id],
        message: `${shape.name} is outside the slide canvas or configured safe margin.`,
        evidence: {
          ...evidenceNumber(shape),
          x: shape.box.x,
          y: shape.box.y,
          right: shape.box.right ?? shape.box.x + shape.box.w,
          bottom: shape.box.bottom ?? shape.box.y + shape.box.h,
          offCanvas
        },
        region: compactRegion(shape.box)
      });
    }

    if (shape.parentGroup) {
      const childBox = shape.box;
      const groupBox = shape.parentGroup.box;
      const overflowLeft = Math.max(0, groupBox.x - childBox.x);
      const overflowRight = Math.max(0, (childBox.right ?? childBox.x + childBox.w) - (groupBox.right ?? groupBox.x + groupBox.w));
      const overflowTop = Math.max(0, groupBox.y - childBox.y);
      const overflowBottom = Math.max(0, (childBox.bottom ?? childBox.y + childBox.h) - (groupBox.bottom ?? groupBox.y + groupBox.h));
      const maxOverflow = Math.max(overflowLeft, overflowRight, overflowTop, overflowBottom);
      if (maxOverflow > 0.002) {
        anomalies.push({
          id: nextId("GROUP_CHILD_OVERFLOW"),
          code: "GROUP_CHILD_OVERFLOW",
          severity: "error",
          unitIndex: slideIndex,
          targetIds: [shape.id, shape.parentGroup.id],
          message: `${shape.name} extends outside parent group ${shape.parentGroup.name}.`,
          evidence: {
            parentGroupId: shape.parentGroup.id,
            parentGroupName: shape.parentGroup.name,
            overflowLeft: round4(overflowLeft),
            overflowRight: round4(overflowRight),
            overflowTop: round4(overflowTop),
            overflowBottom: round4(overflowBottom)
          },
          region: compactRegion({
            x: Math.min(shape.box.x, groupBox.x),
            y: Math.min(shape.box.y, groupBox.y),
            w: Math.max(shape.box.right ?? shape.box.x + shape.box.w, groupBox.right ?? groupBox.x + groupBox.w) - Math.min(shape.box.x, groupBox.x),
            h: Math.max(shape.box.bottom ?? shape.box.y + shape.box.h, groupBox.bottom ?? groupBox.y + groupBox.h) - Math.min(shape.box.y, groupBox.y)
          })
        });
      }
    }
  }

  const candidates = shapes.filter((shape) => shape.box.w * shape.box.h < 0.7);
  for (let leftIndex = 0; leftIndex < candidates.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < candidates.length; rightIndex += 1) {
      const left = candidates[leftIndex];
      const right = candidates[rightIndex];
      if (!left || !right) {
        continue;
      }
      if ((left.kind !== "text" && contains(left.box, right.box)) || (right.kind !== "text" && contains(right.box, left.box))) {
        continue;
      }
      const overlap = intersection(left.box, right.box);
      if (!overlap) {
        continue;
      }
      const overlapArea = overlap.w * overlap.h;
      const maxRatio = Math.max(overlapArea / (left.box.w * left.box.h), overlapArea / (right.box.w * right.box.h));
      const severity = left.kind === "text" && right.kind === "text" || maxRatio > 0.03
        ? "error"
        : "warning";
      anomalies.push({
        id: nextId("SHAPE_OVERLAP"),
        code: "SHAPE_OVERLAP",
        severity,
        unitIndex: slideIndex,
        targetIds: [left.id, right.id],
        message: `${left.name} overlaps ${right.name} by ${round4(maxRatio * 100)}% of the smaller shape ratio.`,
        evidence: {
          overlapRatio: round4(maxRatio),
          leftShape: left.name,
          rightShape: right.name
        },
        region: overlap
      });
    }
  }

  return anomalies;
}

export async function scanPptx(targetPath: string, options: ScanOptions = {}): Promise<ScanResult> {
  const resolvedPath = path.resolve(targetPath);
  const bytes = await readFile(resolvedPath);
  const targetHash = createHash("sha256").update(bytes).digest("hex");
  const files = unzipSync(bytes) as Record<string, Uint8Array>;
  const presentation = parseXml(readZipText(files, "ppt/presentation.xml"));
  const presentationNode = child(presentation, "p:presentation");
  const slideSize = child(presentationNode, "p:sldSz");
  const canvasWidth = attributeNumber(slideSize, "cx", 12_192_000);
  const canvasHeight = attributeNumber(slideSize, "cy", 6_858_000);
  const entries = await resolveSlides(files, presentation);
  const margin = options.safeMargin ?? DEFAULT_MARGIN;
  const units: ArtifactUnit[] = [];
  const anomalies: XrayAnomaly[] = [];

  for (const entry of entries) {
    if (entry.hidden && options.includeHidden === false) {
      continue;
    }
    const slideXml = parseXml(readZipText(files, entry.xmlPath));
    const root = child(slideXml, "p:sld");
    const shapeTree = child(child(root, "p:cSld"), "p:spTree");
    const internalShapes: InternalShape[] = [];
    collectShapes(
      shapeTree,
      entry.slideIndex,
      canvasWidth,
      canvasHeight,
      transformRoot(),
      undefined,
      internalShapes,
      { value: 0 }
    );
    const unit: ArtifactUnit = {
      index: entry.slideIndex,
      name: `Slide ${entry.slideIndex}`,
      hidden: entry.hidden,
      sourcePath: entry.xmlPath,
      shapes: internalShapes.map(({ xEmu: _x, yEmu: _y, wEmu: _w, hEmu: _h, fontSizePt: _font, estimatedLinesNeeded: _lines, capacityLines: _capacity, parentGroup: _parent, ...shape }) => shape)
    };
    units.push(unit);
    anomalies.push(...detectAnomalies(entry.slideIndex, internalShapes, margin));
  }

  const errorCount = anomalies.filter((anomaly) => anomaly.severity === "error").length;
  const warningCount = anomalies.filter((anomaly) => anomaly.severity === "warning").length;
  const infoCount = anomalies.filter((anomaly) => anomaly.severity === "info").length;

  return {
    schemaVersion: "1.0.0",
    scanId: `slidex-${randomUUID()}`,
    domain: "slidex-ray",
    provider: "openxml-pptx",
    targetPath: resolvedPath,
    targetHash: targetHash,
    scannedAt: new Date().toISOString(),
    summary: {
      targetCount: units.length,
      errorCount,
      warningCount,
      infoCount
    },
    canvas: {
      width: canvasWidth,
      height: canvasHeight,
      aspectRatio: round4(canvasWidth / canvasHeight)
    },
    units,
    anomalies
  };
}
