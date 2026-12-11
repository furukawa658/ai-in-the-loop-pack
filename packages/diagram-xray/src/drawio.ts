import { inflateRawSync } from "node:zlib";
import type { XrayAnomaly } from "@ai-in-the-loop/xray-core";

export interface DrawioGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
  relative: boolean;
}

interface DrawioCell {
  id: string;
  value: string;
  style: string;
  vertex: boolean;
  edge: boolean;
  parent: string;
  source: string;
  target: string;
  geometry?: DrawioGeometry;
  geometryInnerXml: string;
  attributes: Record<string, string>;
  innerXml: string;
}

interface DrawioPage {
  id: string;
  name: string;
  attributes: Record<string, string>;
  modelAttributes: Record<string, string>;
  cells: DrawioCell[];
}

export interface DrawioDocument {
  isSvgWrapper: boolean;
  svgUrlEncoded: boolean;
  svgPrefix: string;
  svgSuffix: string;
  mxfileAttributes: Record<string, string>;
  pages: DrawioPage[];
}

interface LayoutNode {
  id: string;
  label: string;
  role: "actor" | "process" | "decision" | "datastore" | "external" | "note";
  groupId?: string;
  emphasis: "normal" | "primary" | "warning";
  layer: number;
  order: number;
}

interface LayoutEdge {
  from: string;
  to: string;
  label?: string;
  kind: "sync" | "async" | "data" | "fallback";
  isBackEdge: boolean;
}

interface LayoutGroup {
  id: string;
  label: string;
}

export interface DrawioLayoutGraph {
  direction: "TD" | "LR";
  groups: LayoutGroup[];
  nodes: LayoutNode[];
  edges: LayoutEdge[];
}

export interface DrawioScanResult {
  pages: Array<{ index: number; name: string }>;
  findings: XrayAnomaly[];
}

export interface DrawioRepairResult extends DrawioScanResult {
  source: string;
  modified: boolean;
  actions: string[];
  autoRepairedCount: number;
}

const grid = 10;
const layout = {
  marginX: 60,
  marginY: 60,
  gapX: 70,
  gapY: 80,
  minimumNodeWidth: 140,
  minimumNodeHeight: 56,
  groupHeader: 30,
  groupPaddingX: 24,
  groupPaddingY: 20
} as const;

function decodeXml(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, decimal: string) => String.fromCodePoint(Number.parseInt(decimal, 10)))
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&")
    .replace(/&nbsp;/gi, " ");
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    .replace(/\r?\n/g, "&#xa;");
}

function parseAttributes(raw: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const pattern = /([a-zA-Z0-9_:-]+)\s*=\s*(["'])([\s\S]*?)\2/g;
  for (const match of raw.matchAll(pattern)) attributes[match[1] ?? ""] = decodeXml(match[3] ?? "");
  return attributes;
}

function attributeText(attributes: Record<string, string>): string {
  return Object.entries(attributes)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}="${escapeXml(value)}"`)
    .join(" ");
}

function numberAttribute(attributes: Record<string, string>, name: string, fallback = 0): number {
  const parsed = Number(attributes[name]);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function decodeDiagramBody(body: string): string {
  const trimmed = body.trim();
  if (trimmed.startsWith("<mxGraphModel")) return trimmed;
  const inflated = inflateRawSync(Buffer.from(trimmed, "base64")).toString("utf8");
  return inflated.trimStart().startsWith("<mxGraphModel") ? inflated : decodeURIComponent(inflated);
}

function parseCell(rawAttributes: string, inner: string): DrawioCell {
  const attributes = parseAttributes(rawAttributes);
  const geometryMatch = inner.match(/<mxGeometry\b([^>]*?)(?:\/>|>([\s\S]*?)<\/mxGeometry>)/i);
  const geometryAttributes = geometryMatch ? parseAttributes(geometryMatch[1] ?? "") : undefined;
  const geometry = geometryAttributes ? {
    x: numberAttribute(geometryAttributes, "x"),
    y: numberAttribute(geometryAttributes, "y"),
    width: numberAttribute(geometryAttributes, "width"),
    height: numberAttribute(geometryAttributes, "height"),
    relative: geometryAttributes.relative === "1"
  } : undefined;
  const geometryInnerXml = geometryMatch?.[2]?.trim() ?? "";
  const strippedInner = geometryMatch
    ? `${inner.slice(0, geometryMatch.index)}${inner.slice((geometryMatch.index ?? 0) + geometryMatch[0].length)}`.trim()
    : inner.trim();
  return {
    id: attributes.id ?? "",
    value: attributes.value ?? "",
    style: attributes.style ?? "",
    vertex: attributes.vertex === "1",
    edge: attributes.edge === "1",
    parent: attributes.parent ?? "",
    source: attributes.source ?? "",
    target: attributes.target ?? "",
    geometry,
    geometryInnerXml,
    attributes,
    innerXml: strippedInner
  };
}

function parseModel(modelXml: string): { modelAttributes: Record<string, string>; cells: DrawioCell[] } {
  const modelMatch = modelXml.match(/<mxGraphModel\b([^>]*)>([\s\S]*?)<\/mxGraphModel>/i);
  if (!modelMatch) throw new Error("Invalid draw.io content: missing mxGraphModel.");
  const rootMatch = modelMatch[2]?.match(/<root>([\s\S]*?)<\/root>/i);
  if (!rootMatch) throw new Error("Invalid draw.io content: missing root.");
  const cells: DrawioCell[] = [];
  const pattern = /<mxCell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/mxCell>)/gi;
  for (const match of rootMatch[1]?.matchAll(pattern) ?? []) cells.push(parseCell(match[1] ?? "", match[2] ?? ""));
  if (cells.length < 2 || !cells.some((cell) => cell.id === "0") || !cells.some((cell) => cell.id === "1")) {
    throw new Error("Invalid draw.io content: root cells 0 and 1 are missing.");
  }
  return { modelAttributes: parseAttributes(modelMatch[1] ?? ""), cells };
}

export function parseDrawioSource(source: string): DrawioDocument {
  let mxfile = source;
  let isSvgWrapper = false;
  let svgUrlEncoded = false;
  let svgPrefix = "";
  let svgSuffix = "";
  const svgMatch = source.match(/<svg\b[^>]*\bcontent="([^"]*)"[\s\S]*$/i);
  if (svgMatch) {
    const contentStart = svgMatch.index! + svgMatch[0].indexOf('content="') + 'content="'.length;
    isSvgWrapper = true;
    svgPrefix = source.slice(0, contentStart);
    svgSuffix = source.slice(contentStart + (svgMatch[1]?.length ?? 0));
    mxfile = decodeXml(svgMatch[1] ?? "");
    if (!mxfile.trimStart().startsWith("<mxfile") && mxfile.includes("%")) {
      try {
        mxfile = decodeURIComponent(mxfile);
        svgUrlEncoded = true;
      } catch { throw new Error("Invalid draw.io SVG content: malformed URL encoding."); }
    }
  }
  const mxfileMatch = mxfile.match(/<mxfile\b([^>]*)>([\s\S]*?)<\/mxfile>/i);
  if (!mxfileMatch) throw new Error("Invalid draw.io content: missing mxfile.");
  const pages: DrawioPage[] = [];
  const diagramPattern = /<diagram\b([^>]*)>([\s\S]*?)<\/diagram>/gi;
  for (const diagramMatch of mxfileMatch[2]?.matchAll(diagramPattern) ?? []) {
    const attributes = parseAttributes(diagramMatch[1] ?? "");
    const parsed = parseModel(decodeDiagramBody(diagramMatch[2] ?? ""));
    pages.push({
      id: attributes.id ?? `page-${pages.length + 1}`,
      name: attributes.name ?? `Page-${pages.length + 1}`,
      attributes,
      modelAttributes: parsed.modelAttributes,
      cells: parsed.cells
    });
  }
  if (pages.length === 0) throw new Error("Invalid draw.io content: missing diagram page.");
  return { isSvgWrapper, svgUrlEncoded, svgPrefix, svgSuffix, mxfileAttributes: parseAttributes(mxfileMatch[1] ?? ""), pages };
}

function serializeGeometry(geometry: DrawioGeometry, innerXml: string): string {
  const attributes = [
    ...(geometry.relative ? ['relative="1"'] : []),
    `x="${geometry.x}"`,
    `y="${geometry.y}"`,
    `width="${geometry.width}"`,
    `height="${geometry.height}"`,
    'as="geometry"'
  ];
  return innerXml ? `<mxGeometry ${attributes.join(" ")}>${innerXml}</mxGeometry>` : `<mxGeometry ${attributes.join(" ")} />`;
}

function serializeCell(cell: DrawioCell): string {
  const attributes = attributeText(cell.attributes);
  if (!cell.geometry && !cell.innerXml) return `          <mxCell ${attributes} />`;
  const inner = cell.geometry ? serializeGeometry(cell.geometry, cell.geometryInnerXml) : "";
  const preserved = [inner, cell.innerXml].filter(Boolean).map((value) => `            ${value}`).join("\n");
  return `          <mxCell ${attributes}>\n${preserved}\n          </mxCell>`;
}

export function serializeDrawioSource(document: DrawioDocument): string {
  const pages = document.pages.map((page) => {
    const modelAttributes = attributeText(page.modelAttributes);
    const cells = page.cells.map(serializeCell).join("\n");
    return `  <diagram ${attributeText(page.attributes)}>\n    <mxGraphModel ${modelAttributes}>\n      <root>\n${cells}\n      </root>\n    </mxGraphModel>\n  </diagram>`;
  }).join("\n");
  const mxfile = `<?xml version="1.0" encoding="UTF-8"?>\n<mxfile ${attributeText(document.mxfileAttributes)}>\n${pages}\n</mxfile>`;
  if (!document.isSvgWrapper) return mxfile;
  const encoded = document.svgUrlEncoded ? encodeURIComponent(mxfile) : escapeXml(mxfile);
  return `${document.svgPrefix}${encoded}${document.svgSuffix}`;
}

function textWithoutMarkup(value: string): string {
  return decodeXml(value)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/div>|<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .trim();
}

function characterUnits(value: string): number {
  let units = 0;
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    const wide = (code >= 0x3000 && code <= 0x9fff) || (code >= 0xff01 && code <= 0xff60) || (code >= 0xac00 && code <= 0xd7af);
    units += wide ? 1 : 0.58;
  }
  return units;
}

function estimatedTextBounds(value: string, fontSize = 12): { width: number; height: number; lineCount: number } {
  const plain = textWithoutMarkup(value);
  if (!plain) return { width: 0, height: 0, lineCount: 0 };
  const lines = plain.split(/\r?\n/);
  return {
    width: Math.ceil(Math.max(...lines.map((line) => characterUnits(line))) * fontSize + 24),
    height: Math.ceil(lines.length * fontSize * 1.45 + 16),
    lineCount: lines.length
  };
}

function styleNumber(style: string, name: string, fallback: number): number {
  const match = style.match(new RegExp(`${name}=(\\d+(?:\\.\\d+)?)`));
  return match ? Number(match[1]) : fallback;
}

function intersectionArea(left: DrawioGeometry, right: DrawioGeometry): number {
  const overlapX = Math.max(0, Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x));
  const overlapY = Math.max(0, Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y));
  return overlapX * overlapY;
}

function snapUp(value: number): number {
  return Math.ceil(value / grid) * grid;
}

function lineIntersectsRect(
  start: { x: number; y: number },
  end: { x: number; y: number },
  rectangle: DrawioGeometry
): boolean {
  const directionX = end.x - start.x;
  const directionY = end.y - start.y;
  const values = [
    { p: -directionX, q: start.x - rectangle.x },
    { p: directionX, q: rectangle.x + rectangle.width - start.x },
    { p: -directionY, q: start.y - rectangle.y },
    { p: directionY, q: rectangle.y + rectangle.height - start.y }
  ];
  let minimum = 0;
  let maximum = 1;
  for (const value of values) {
    if (value.p === 0) {
      if (value.q < 0) return false;
      continue;
    }
    const ratio = value.q / value.p;
    if (value.p < 0) minimum = Math.max(minimum, ratio);
    else maximum = Math.min(maximum, ratio);
    if (minimum > maximum) return false;
  }
  return true;
}

function review(
  disposition: "automatic" | "ai_review" | "human_review",
  reason: string
): { disposition: "automatic" | "ai_review" | "human_review"; reason: string } {
  return { disposition, reason };
}

function finding(
  code: string,
  severity: XrayAnomaly["severity"],
  pageIndex: number,
  message: string,
  policy: "automatic" | "ai_review" | "human_review",
  evidence: XrayAnomaly["evidence"] = {}
): XrayAnomaly {
  const disposition = policy === "automatic" ? review("automatic", "The finding changes geometry only and has a deterministic bounded correction.")
    : policy === "human_review" ? review("human_review", "The finding changes identity or structural meaning and needs explicit confirmation.")
      : review("ai_review", "The intended diagram meaning must be compared with the source before correction.");
  return {
    id: `${code}-${pageIndex}-${message}`,
    code,
    severity,
    unitIndex: pageIndex,
    targetIds: [],
    message,
    evidence: { ...evidence, policy },
    review: disposition
  };
}

function containerIds(page: DrawioPage): Set<string> {
  return new Set(page.cells.filter((cell) => cell.parent && cell.parent !== "0" && cell.parent !== "1").map((cell) => cell.parent));
}

function vertices(page: DrawioPage): DrawioCell[] {
  const containers = containerIds(page);
  return page.cells.filter((cell) => cell.vertex && cell.geometry && !containers.has(cell.id));
}

function absoluteGeometry(page: DrawioPage, cell: DrawioCell, seen = new Set<string>()): DrawioGeometry | undefined {
  if (!cell.geometry || seen.has(cell.id)) return undefined;
  seen.add(cell.id);
  const geometry = { ...cell.geometry };
  if (!cell.parent || cell.parent === "0" || cell.parent === "1") return geometry;
  const parent = page.cells.find((candidate) => candidate.id === cell.parent);
  if (!parent?.geometry) return geometry;
  const parentGeometry = absoluteGeometry(page, parent, seen);
  if (!parentGeometry) return geometry;
  geometry.x += parentGeometry.x;
  geometry.y += parentGeometry.y;
  return geometry;
}

function analyzePage(page: DrawioPage, pageIndex: number): XrayAnomaly[] {
  const findings: XrayAnomaly[] = [];
  const cells = new Map<string, DrawioCell>();
  const duplicates = new Set<string>();
  for (const cell of page.cells) {
    if (cells.has(cell.id)) duplicates.add(cell.id);
    cells.set(cell.id, cell);
  }
  for (const id of [...duplicates].sort()) findings.push(finding("DIAG-DRAWIO-002", "error", pageIndex, `Duplicate mxCell id '${id}' detected.`, "human_review", { cellId: id }));

  const edges = page.cells.filter((cell) => cell.edge);
  for (const edge of edges) {
    const ambiguousEndpoint = duplicates.has(edge.source) || duplicates.has(edge.target);
    if (!edge.source || !edge.target || !cells.get(edge.source)?.vertex || !cells.get(edge.target)?.vertex || ambiguousEndpoint) {
      findings.push(finding("DIAG-DRAWIO-001", "error", pageIndex, `Edge '${edge.id}' has unresolved or ambiguous endpoint(s).`, "ai_review", {
        cellId: edge.id,
        source: edge.source || null,
        target: edge.target || null,
        ambiguousEndpoint
      }));
    }
  }

  const containers = containerIds(page);
  for (const cell of vertices(page)) {
    const fontSize = styleNumber(cell.style, "fontSize", 12);
    const required = estimatedTextBounds(cell.value, fontSize);
    if (cell.geometry && (required.width > cell.geometry.width || required.height > cell.geometry.height)) {
      findings.push(finding("DIAG-DRAWIO-003", "warning", pageIndex, `Label for '${cell.id}' overflows its box.`, "automatic", {
        cellId: cell.id,
        current: { width: cell.geometry.width, height: cell.geometry.height },
        required
      }));
    }
  }

  const byParent = new Map<string, DrawioCell[]>();
  for (const cell of vertices(page)) {
    const parent = cell.parent || "1";
    const entries = byParent.get(parent) ?? [];
    entries.push(cell);
    byParent.set(parent, entries);
  }
  for (const siblings of byParent.values()) {
    siblings.sort((left, right) => left.geometry!.y - right.geometry!.y || left.geometry!.x - right.geometry!.x || left.id.localeCompare(right.id));
    for (let first = 0; first < siblings.length; first++) {
      for (let second = first + 1; second < siblings.length; second++) {
        const left = siblings[first]!.geometry!;
        const right = siblings[second]!.geometry!;
        const area = intersectionArea(left, right);
        if (area <= 0) continue;
        const ratio = area / Math.max(1, Math.min(left.width * left.height, right.width * right.height));
        const policy = ratio < 0.35 ? "automatic" : "ai_review";
        findings.push(finding("DIAG-DRAWIO-004", "warning", pageIndex, `Vertices '${siblings[first]!.id}' and '${siblings[second]!.id}' overlap.`, policy, {
          cellId: siblings[second]!.id,
          overlapWith: siblings[first]!.id,
          overlapRatio: ratio
        }));
      }
    }
  }

  for (const parentId of [...containers].sort()) {
    if (parentId === "0" || parentId === "1") continue;
    const parent = cells.get(parentId);
    const children = byParent.get(parentId) ?? [];
    if (!parent?.geometry || children.length === 0) continue;
    const minX = Math.min(...children.map((child) => child.geometry!.x));
    const minY = Math.min(...children.map((child) => child.geometry!.y));
    const maxX = Math.max(...children.map((child) => child.geometry!.x + child.geometry!.width));
    const maxY = Math.max(...children.map((child) => child.geometry!.y + child.geometry!.height));
    const header = styleNumber(parent.style, "startSize", 30);
    if (minX < 16 || minY < header + 12 || maxX + 16 > parent.geometry.width || maxY + 16 > parent.geometry.height) {
      const policy = minX < 16 || minY < header + 12 ? "ai_review" : "automatic";
      findings.push(finding("DIAG-DRAWIO-005", "warning", pageIndex, `Container '${parentId}' does not contain all child bounds.`, policy, {
        cellId: parentId,
        required: { width: maxX + 20, height: maxY + 20 },
        minimum: { x: minX, y: minY }
      }));
    }
  }

  if (edges.length >= 3) {
    const unlabeled = edges.filter((edge) => !edge.value.trim()).length;
    if (unlabeled / edges.length > 0.5) findings.push(finding("DIAG-DRAWIO-006", "info", pageIndex, `${unlabeled} of ${edges.length} edges have no label.`, "ai_review", { unlabeled, edgeCount: edges.length }));
  }

  const connected = new Set(edges.flatMap((edge) => [edge.source, edge.target]).filter(Boolean));
  if (vertices(page).length > 1) {
    for (const cell of vertices(page)) {
      if (!connected.has(cell.id)) findings.push(finding("DIAG-DRAWIO-007", "warning", pageIndex, `Vertex '${cell.id}' is not connected by an edge.`, "ai_review", { cellId: cell.id }));
    }
  }

  for (const edge of edges.filter((cell) => cell.value.trim() && cell.geometry && !cell.geometry.relative)) {
    const required = estimatedTextBounds(edge.value, styleNumber(edge.style, "fontSize", 11));
    const labelBounds = { ...edge.geometry!, width: required.width, height: required.height };
    for (const vertex of vertices(page)) {
      if (intersectionArea(labelBounds, vertex.geometry!) > 0) {
        findings.push(finding("DIAG-DRAWIO-008", "warning", pageIndex, `Edge label '${edge.id}' collides with vertex '${vertex.id}'.`, "automatic", {
          cellId: edge.id,
          collidesWith: vertex.id
        }));
      }
    }
  }

  for (const edge of edges) {
    const source = cells.get(edge.source);
    const target = cells.get(edge.target);
    if (!source || !target) continue;
    const sourceGeometry = absoluteGeometry(page, source);
    const targetGeometry = absoluteGeometry(page, target);
    if (!sourceGeometry || !targetGeometry) continue;
    const start = { x: sourceGeometry.x + sourceGeometry.width / 2, y: sourceGeometry.y + sourceGeometry.height / 2 };
    const end = { x: targetGeometry.x + targetGeometry.width / 2, y: targetGeometry.y + targetGeometry.height / 2 };
    for (const vertex of vertices(page)) {
      if (vertex.id === edge.source || vertex.id === edge.target) continue;
      const vertexGeometry = absoluteGeometry(page, vertex);
      if (vertexGeometry && lineIntersectsRect(start, end, vertexGeometry)) findings.push(finding("DIAG-DRAWIO-009", "info", pageIndex, `Edge '${edge.id}' may cross unrelated vertex '${vertex.id}'.`, "ai_review", {
        cellId: edge.id,
        crosses: vertex.id
      }));
    }
  }
  return findings;
}

function syncGeometryAttributes(cell: DrawioCell): void {
  if (!cell.geometry) return;
  cell.attributes.id = cell.id;
}

function applyAutomaticRepairs(document: DrawioDocument): string[] {
  const actions: string[] = [];
  for (const page of document.pages) {
    const containers = containerIds(page);
    for (const cell of vertices(page)) {
      const fontSize = styleNumber(cell.style, "fontSize", 12);
      const required = estimatedTextBounds(cell.value, fontSize);
      if (!cell.geometry) continue;
      const width = snapUp(Math.max(cell.geometry.width, required.width));
      const height = snapUp(Math.max(cell.geometry.height, required.height));
      if (width !== cell.geometry.width || height !== cell.geometry.height) {
        cell.geometry.width = width;
        cell.geometry.height = height;
        syncGeometryAttributes(cell);
        actions.push(`DIAG-DRAWIO-003: expanded ${cell.id}`);
      }
    }

    const byParent = new Map<string, DrawioCell[]>();
    for (const cell of vertices(page)) {
      const key = cell.parent || "1";
      const entries = byParent.get(key) ?? [];
      entries.push(cell);
      byParent.set(key, entries);
    }
    for (const siblings of byParent.values()) {
      siblings.sort((left, right) => left.geometry!.y - right.geometry!.y || left.geometry!.x - right.geometry!.x || left.id.localeCompare(right.id));
      for (let first = 0; first < siblings.length; first++) {
        for (let second = first + 1; second < siblings.length; second++) {
          const left = siblings[first]!.geometry!;
          const right = siblings[second]!.geometry!;
          const area = intersectionArea(left, right);
          if (area <= 0) continue;
          const ratio = area / Math.max(1, Math.min(left.width * left.height, right.width * right.height));
          if (ratio >= 0.35) continue;
          const overlapX = Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x);
          const overlapY = Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y);
          if (overlapX <= overlapY) right.x = snapUp(right.x + overlapX + 20);
          else right.y = snapUp(right.y + overlapY + 20);
          actions.push(`DIAG-DRAWIO-004: separated ${siblings[second]!.id}`);
        }
      }
    }

    const cellMap = new Map(page.cells.map((cell) => [cell.id, cell]));
    for (const parentId of [...containers].sort()) {
      const parent = cellMap.get(parentId);
      const children = byParent.get(parentId) ?? [];
      if (!parent?.geometry || children.length === 0) continue;
      const minX = Math.min(...children.map((child) => child.geometry!.x));
      const minY = Math.min(...children.map((child) => child.geometry!.y));
      const maxX = Math.max(...children.map((child) => child.geometry!.x + child.geometry!.width));
      const maxY = Math.max(...children.map((child) => child.geometry!.y + child.geometry!.height));
      const header = styleNumber(parent.style, "startSize", 30);
      if (minX < 16 || minY < header + 12) continue;
      const width = snapUp(Math.max(parent.geometry.width, maxX + 20));
      const height = snapUp(Math.max(parent.geometry.height, maxY + 20));
      if (width !== parent.geometry.width || height !== parent.geometry.height) {
        parent.geometry.width = width;
        parent.geometry.height = height;
        actions.push(`DIAG-DRAWIO-005: expanded ${parentId}`);
      }
    }

    for (const edge of page.cells.filter((cell) => cell.edge && cell.value.trim() && cell.geometry && !cell.geometry.relative)) {
      const required = estimatedTextBounds(edge.value, styleNumber(edge.style, "fontSize", 11));
      const labelBounds = { ...edge.geometry!, width: required.width, height: required.height };
      if (!vertices(page).some((vertex) => intersectionArea(labelBounds, vertex.geometry!) > 0)) continue;
      edge.geometry!.y += 16;
      actions.push(`DIAG-DRAWIO-008: offset ${edge.id}`);
    }
  }
  return actions;
}

export function scanDrawioSource(source: string): DrawioScanResult {
  const document = parseDrawioSource(source);
  return {
    pages: document.pages.map((page, index) => ({ index, name: page.name })),
    findings: document.pages.flatMap((page, index) => analyzePage(page, index))
  };
}

export function repairDrawioSource(source: string): DrawioRepairResult {
  const document = parseDrawioSource(source);
  const actions: string[] = [];
  for (let pass = 0; pass < 16; pass++) {
    const repaired = applyAutomaticRepairs(document);
    if (repaired.length === 0) break;
    actions.push(...repaired);
  }
  const serialized = actions.length > 0 ? serializeDrawioSource(document) : source;
  const verified = parseDrawioSource(serialized);
  const findings = verified.pages.flatMap((page, index) => analyzePage(page, index));
  const automaticRemaining = findings.filter((item) => item.evidence.policy === "automatic");
  if (automaticRemaining.length > 0) {
    const remaining = automaticRemaining.map((item) => `${item.code}:${String(item.evidence.cellId ?? "unknown")}`).join(", ");
    throw new Error(`Automatic draw.io geometry repair did not converge after 16 passes (${remaining}); source was not written.`);
  }
  return {
    source: serialized,
    modified: actions.length > 0,
    actions: [...new Set(actions)],
    autoRepairedCount: actions.length,
    pages: verified.pages.map((page, index) => ({ index, name: page.name })),
    findings
  };
}

function snap(value: number): number {
  return Math.ceil(value / grid) * grid;
}

function wrapAndMeasureLabel(label: string, maximumUnits = 14, fontSize = 12): { label: string; width: number; height: number } {
  const lines: string[] = [];
  for (const sourceLine of label.split(/\r?\n/)) {
    let current = "";
    let units = 0;
    for (const character of sourceLine) {
      const nextUnits = characterUnits(character);
      if (units + nextUnits > maximumUnits && current) {
        lines.push(current);
        current = character;
        units = nextUnits;
      } else {
        current += character;
        units += nextUnits;
      }
    }
    if (current) lines.push(current);
  }
  const finalLines = lines.length > 0 ? lines : [""];
  const width = Math.max(layout.minimumNodeWidth, snap(Math.max(...finalLines.map(characterUnits)) * fontSize + 32));
  const height = Math.max(layout.minimumNodeHeight, snap(finalLines.length * fontSize * 1.5 + 20));
  return { label: finalLines.join("\n"), width, height };
}

function vertexStyle(role: LayoutNode["role"], emphasis: LayoutNode["emphasis"]): string {
  const base: Record<LayoutNode["role"], string> = {
    actor: "rounded=1;whiteSpace=wrap;html=0;arcSize=50;fontSize=12;fontStyle=1;",
    process: "rounded=1;whiteSpace=wrap;html=0;arcSize=12;fontSize=12;",
    decision: "rhombus;whiteSpace=wrap;html=0;fontSize=12;",
    datastore: "shape=cylinder3;whiteSpace=wrap;html=0;boundedLbl=1;backgroundOutline=1;fontSize=12;",
    external: "shape=process;whiteSpace=wrap;html=0;backgroundOutline=1;size=0.1;fontSize=12;",
    note: "shape=note;whiteSpace=wrap;html=0;backgroundOutline=1;size=14;fontSize=12;"
  };
  const palette: Record<LayoutNode["emphasis"], string> = {
    normal: "fillColor=#ffffff;strokeColor=#334155;fontColor=#0f172a;strokeWidth=1;",
    primary: "fillColor=#eff6ff;strokeColor=#2563eb;fontColor=#1e3a8a;strokeWidth=2;",
    warning: "fillColor=#fef2f2;strokeColor=#dc2626;fontColor=#7f1d1d;strokeWidth=2;"
  };
  return `${base[role]}${palette[emphasis]}`;
}

function edgeStyle(kind: LayoutEdge["kind"], direction: "TD" | "LR", isBack: boolean): string {
  const color: Record<LayoutEdge["kind"], string> = {
    sync: "strokeColor=#334155;strokeWidth=1.5;endArrow=block;endFill=1;",
    async: "strokeColor=#0284c7;strokeWidth=1.5;dashed=1;dashPattern=6 4;endArrow=block;endFill=1;",
    data: "strokeColor=#0f766e;strokeWidth=2.5;endArrow=block;endFill=1;",
    fallback: "strokeColor=#dc2626;strokeWidth=1.5;dashed=1;dashPattern=3 3;endArrow=block;endFill=1;"
  };
  const ports = isBack
    ? direction === "TD" ? "exitX=1;exitY=0.5;entryX=1;entryY=0.5;" : "exitX=0.5;exitY=1;entryX=0.5;entryY=1;"
    : direction === "TD" ? "exitX=0.5;exitY=1;entryX=0.5;entryY=0;" : "exitX=1;exitY=0.5;entryX=0;entryY=0.5;";
  return `edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=0;fontSize=11;labelBackgroundColor=#ffffff;${color[kind]}${ports}`;
}

export function emitDrawioXml(graph: DrawioLayoutGraph): string {
  const sortedNodes = [...graph.nodes].sort((left, right) => left.layer - right.layer || left.order - right.order || left.id.localeCompare(right.id));
  const measured = new Map<string, { label: string; width: number; height: number }>();
  for (const node of sortedNodes) {
    const result = wrapAndMeasureLabel(node.label);
    if (node.role === "decision") {
      result.width = snap(result.width * 1.25);
      result.height = snap(result.height * 1.35);
    } else if (node.role === "datastore") result.height = snap(result.height + 16);
    measured.set(node.id, result);
  }
  const byLayer = new Map<number, LayoutNode[]>();
  for (const node of sortedNodes) {
    const entries = byLayer.get(node.layer) ?? [];
    entries.push(node);
    byLayer.set(node.layer, entries);
  }
  const positioned = new Map<string, LayoutNode & { absX: number; absY: number; width: number; height: number; formattedLabel: string }>();
  let cursor = graph.direction === "TD" ? layout.marginY : layout.marginX;
  for (const layer of [...byLayer.keys()].sort((left, right) => left - right)) {
    let secondary = graph.direction === "TD" ? layout.marginX : layout.marginY;
    let maximumPrimary = 0;
    for (const node of byLayer.get(layer)!) {
      const result = measured.get(node.id)!;
      const groupBuffer = node.groupId ? 24 : 0;
      const absX = graph.direction === "TD" ? secondary + groupBuffer : cursor + groupBuffer;
      const absY = graph.direction === "TD" ? cursor + groupBuffer : secondary + groupBuffer;
      positioned.set(node.id, { ...node, absX, absY, width: result.width, height: result.height, formattedLabel: result.label });
      if (graph.direction === "TD") {
        secondary += result.width + layout.gapX + groupBuffer;
        maximumPrimary = Math.max(maximumPrimary, result.height + groupBuffer);
      } else {
        secondary += result.height + layout.gapY + groupBuffer;
        maximumPrimary = Math.max(maximumPrimary, result.width + groupBuffer);
      }
    }
    cursor += maximumPrimary + (graph.direction === "TD" ? layout.gapY : layout.gapX);
  }

  const groups = new Map<string, { x: number; y: number; width: number; height: number; label: string }>();
  for (const group of [...graph.groups].sort((left, right) => left.id.localeCompare(right.id))) {
    const members = [...positioned.values()].filter((node) => node.groupId === group.id);
    if (members.length === 0) continue;
    const x = snap(Math.max(grid, Math.min(...members.map((node) => node.absX)) - layout.groupPaddingX));
    const y = snap(Math.max(grid, Math.min(...members.map((node) => node.absY)) - layout.groupHeader - layout.groupPaddingY));
    const width = snap(Math.max(...members.map((node) => node.absX + node.width)) - x + layout.groupPaddingX);
    const height = snap(Math.max(...members.map((node) => node.absY + node.height)) - y + layout.groupPaddingY);
    groups.set(group.id, { x, y, width, height, label: group.label });
  }

  const groupCells = [...groups].sort(([left], [right]) => left.localeCompare(right)).map(([id, group]) =>
    `          <mxCell id="grp_${escapeXml(id)}" value="${escapeXml(group.label)}" style="swimlane;whiteSpace=wrap;html=0;startSize=${layout.groupHeader};fillColor=#f8fafc;strokeColor=#94a3b8;fontColor=#1e293b;fontStyle=1;fontSize=12;" vertex="1" parent="1">\n            <mxGeometry x="${group.x}" y="${group.y}" width="${group.width}" height="${group.height}" as="geometry" />\n          </mxCell>`
  );
  const nodeCells = sortedNodes.map((node) => {
    const positionedNode = positioned.get(node.id)!;
    const group = node.groupId ? groups.get(node.groupId) : undefined;
    const x = group ? positionedNode.absX - group.x : positionedNode.absX;
    const y = group ? positionedNode.absY - group.y : positionedNode.absY;
    return `          <mxCell id="node_${escapeXml(node.id)}" value="${escapeXml(positionedNode.formattedLabel)}" style="${escapeXml(vertexStyle(node.role, node.emphasis))}" vertex="1" parent="${group ? `grp_${escapeXml(node.groupId!)}` : "1"}">\n            <mxGeometry x="${x}" y="${y}" width="${positionedNode.width}" height="${positionedNode.height}" as="geometry" />\n          </mxCell>`;
  });
  const edges = [...graph.edges]
    .sort((left, right) => Number(left.isBackEdge || left.kind === "fallback") - Number(right.isBackEdge || right.kind === "fallback") || left.from.localeCompare(right.from) || left.to.localeCompare(right.to))
    .filter((edge) => positioned.has(edge.from) && positioned.has(edge.to))
    .map((edge, index) => `          <mxCell id="edge_${index + 1}_${escapeXml(edge.from)}_${escapeXml(edge.to)}" value="${escapeXml(edge.label ?? "")}" style="${escapeXml(edgeStyle(edge.kind, graph.direction, edge.isBackEdge || edge.kind === "fallback"))}" edge="1" parent="1" source="node_${escapeXml(edge.from)}" target="node_${escapeXml(edge.to)}">\n            <mxGeometry relative="1" as="geometry" />\n          </mxCell>`);
  const right = Math.max(800, ...[...positioned.values()].map((node) => node.absX + node.width + layout.marginX), ...[...groups.values()].map((group) => group.x + group.width + layout.marginX));
  const bottom = Math.max(600, ...[...positioned.values()].map((node) => node.absY + node.height + layout.marginY), ...[...groups.values()].map((group) => group.y + group.height + layout.marginY));
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<mxfile host="DIAGRAM-X-RAY" modified="2026-01-01T00:00:00.000Z" agent="DIAGRAM-X-RAY" version="1.0">',
    '  <diagram id="diagram_1" name="Page-1">',
    `    <mxGraphModel dx="1000" dy="800" grid="1" gridSize="10" guides="1" page="1" pageScale="1" pageWidth="${right}" pageHeight="${bottom}" math="0" shadow="0">`,
    '      <root>',
    '          <mxCell id="0" />',
    '          <mxCell id="1" parent="0" />',
    ...groupCells,
    ...nodeCells,
    ...edges,
    '      </root>',
    '    </mxGraphModel>',
    '  </diagram>',
    '</mxfile>'
  ].join("\n");
}
