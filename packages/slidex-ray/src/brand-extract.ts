import { createHash } from "node:crypto";
import { unzipSync } from "fflate";
import { validateSlidexConfig, type SafeMargin, type SlidexConfig } from "./config.js";
import { scanPptxNative } from "./native.js";
import {
  LEAF_ELEMENT,
  attribute,
  decodeXml,
  findPlaceholder,
  partXml,
  placeholderOf,
  rawId,
  relatedPart,
  relationships,
  themeFontMap,
  unscannedElements,
  xfrmBox,
  type Box,
  type PackageFiles
} from "./ooxml.js";

export type BrandField =
  | "typography.allowedFontFamilies"
  | "typography.minTitleFontSizePt"
  | "typography.minBodyFontSizePt"
  | "palette.allowedHex"
  | "layout.safeMargin";

export interface BrandEvidence {
  origin: "theme" | "master" | "layout" | "slide";
  part: string;
  slide?: number;
  shapeId?: string;
}

export interface BrandCandidate {
  field: BrandField;
  value: string | number | SafeMargin;
  status: "confirmed" | "needs-review";
  reason: string;
  evidenceCount: number;
  evidence: BrandEvidence[];
}

export interface BrandExtraction {
  sourceHash: string;
  config: SlidexConfig;
  needsReview: boolean;
  unconfirmedFields: BrandField[];
  candidates: BrandCandidate[];
}

const FIELDS: BrandField[] = [
  "typography.allowedFontFamilies",
  "typography.minTitleFontSizePt",
  "typography.minBodyFontSizePt",
  "palette.allowedHex",
  "layout.safeMargin"
];
const MAX_EVIDENCE = 20;
const MARGIN_TOLERANCE = 0.0001;
const COLOR_SLOTS = ["dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"];
const UTILITY_PLACEHOLDERS = new Set(["dt", "ftr", "sldNum", "hdr"]);
const CJK_CHARACTER = /[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]/u;
const NON_CJK_CHARACTER = /[^\s\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]/u;

interface Theme {
  part: string;
  fonts: Map<string, string>;
  colors: Map<string, string>;
}

interface Master {
  part: string;
  xml: string;
  theme: Theme | null;
  colorMap: Map<string, string>;
}

interface TextSource {
  origin: "layout" | "slide";
  part: string;
  slide?: number;
  xml: string;
  master: Master | null;
  layoutXml: string;
  shapeId(raw: string): string;
}

interface Usage {
  fonts: Map<string, BrandEvidence[]>;
  colors: Map<string, BrandEvidence[]>;
}

interface TextRun {
  size: number;
  fonts: string[];
  color: string | undefined;
}

type SizeSample = { size: number; evidence: BrandEvidence };

function parseTheme(files: PackageFiles, part: string): Theme {
  const xml = partXml(files, part);
  const scheme = xml.match(/<a:clrScheme\b[^>]*>([\s\S]*?)<\/a:clrScheme>/u)?.[1] ?? "";
  const colors = new Map<string, string>();
  for (const slot of COLOR_SLOTS) {
    const body = scheme.match(new RegExp(`<a:${slot}>([\\s\\S]*?)</a:${slot}>`, "u"))?.[1] ?? "";
    const hex = body.match(/<a:srgbClr\b[^>]*\bval="([0-9a-f]{6})"/iu)?.[1]
      ?? body.match(/<a:sysClr\b[^>]*\blastClr="([0-9a-f]{6})"/iu)?.[1];
    if (hex) {
      colors.set(slot, `#${hex.toUpperCase()}`);
    }
  }
  return { part, fonts: themeFontMap(xml), colors };
}

function parseMaster(files: PackageFiles, part: string): Master {
  const xml = partXml(files, part);
  const themePart = relatedPart(files, part, "theme");
  const colorMapXml = xml.match(/<p:clrMap\b[^>]*>/u)?.[0] ?? "";
  const colorMap = new Map<string, string>();
  for (const key of ["bg1", "tx1", "bg2", "tx2"]) {
    const mapped = attribute(colorMapXml, key);
    if (mapped) {
      colorMap.set(key, mapped);
    }
  }
  return { part, xml, theme: themePart && files[themePart] ? parseTheme(files, themePart) : null, colorMap };
}

function resolveFont(master: Master | null, typeface: string): string | undefined {
  const raw = decodeXml(typeface);
  return raw.startsWith("+") ? master?.theme?.fonts.get(raw) : raw || undefined;
}

function resolveColor(master: Master | null, kind: string, value: string): string | undefined {
  if (kind === "srgbClr") {
    return `#${value.toUpperCase()}`;
  }
  return master?.theme?.colors.get(master.colorMap.get(value) ?? value);
}

function elementColors(xml: string, master: Master | null): string[] {
  return [...xml.matchAll(/<a:(srgbClr|schemeClr)\b[^>]*\bval="(\w+)"/g)].flatMap((match) => {
    const hex = resolveColor(master, match[1]!, match[2]!);
    return hex ? [hex] : [];
  });
}

function elementFonts(xml: string, master: Master | null): string[] {
  return [...xml.matchAll(/<a:(?:latin|ea)\b[^>]*\btypeface="([^"]+)"/g)].flatMap((match) => {
    const resolved = resolveFont(master, match[1]!);
    return resolved ? [resolved] : [];
  });
}

function textColor(xml: string): { kind: string; value: string } | undefined {
  const direct = xml.replace(/<a:(ln|effectLst|highlight)\b(?:[^>]*\/>|[^>]*>[\s\S]*?<\/a:\1>)/g, "");
  const match = direct.match(/<a:solidFill>\s*<a:(srgbClr|schemeClr)\b[^>]*\bval="(\w+)"/u);
  return match ? { kind: match[1]!, value: match[2]! } : undefined;
}

function levelDefaults(styleXml: string, level: number): string {
  const properties = styleXml.match(new RegExp(`<a:lvl${level}pPr\\b[^>]*(?<!/)>([\\s\\S]*?)</a:lvl${level}pPr>`, "u"))?.[1] ?? "";
  return properties.match(/<a:defRPr\b(?:[^>]*?\/>|[^>]*>[\s\S]*?<\/a:defRPr>)/u)?.[0] ?? "";
}

function section(xml: string, tag: string): string {
  return xml.match(new RegExp(`<${tag}\\b[^>]*(?<!/)>([\\s\\S]*?)</${tag}>`, "u"))?.[1] ?? "";
}

function isTitleElement(xml: string): boolean {
  const placeholder = placeholderOf(xml);
  if (placeholder) {
    return placeholder.type === "title" || placeholder.type === "ctrTitle";
  }
  const name = xml.match(/<p:cNvPr\b[^>]*\bname="([^"]*)"/u)?.[1] ?? "";
  return /title/i.test(name) && !/sub-?title/i.test(name);
}

// p:style references only draw a fill or line when the shape properties do not override them.
function visibleColors(xml: string, master: Master | null): string[] {
  const style = xml.match(/<p:style>[\s\S]*?<\/p:style>/u)?.[0] ?? "";
  const body = xml
    .replace(style, "")
    .replace(/<a:extLst>[\s\S]*?<\/a:extLst>/g, "")
    .replace(/<a:endParaRPr\b(?:[^>]*?\/>|[^>]*(?<!\/)>[\s\S]*?<\/a:endParaRPr>)/g, "");
  const properties = section(body, "p:spPr");
  const line = properties.match(/<a:ln\b(?:[^>]*?\/>|[^>]*(?<!\/)>[\s\S]*?<\/a:ln>)/u)?.[0] ?? "";
  const fill = /<a:(?:noFill|solidFill|gradFill|blipFill|pattFill|grpFill)\b/;
  const reference = (tag: string) => {
    const match = style.match(new RegExp(`<a:${tag}\\b[^>]*\\bidx="(\\d+)"[^>]*(?<!/)>([\\s\\S]*?)</a:${tag}>`, "u"));
    return match && match[1] !== "0" ? match[2]! : "";
  };
  return elementColors(
    body
      + (fill.test(properties.replace(line, "")) ? "" : reference("fillRef"))
      + (fill.test(line) ? "" : reference("lnRef")),
    master
  );
}

function isHidden(xml: string): boolean {
  return /<p:cNvPr\b[^>]*\bhidden="(?:1|true)"/u.test(xml);
}

// Resolves each run the way PowerPoint inherits it: run, shape, layout, master, then presentation defaults.
function textRuns(xml: string, source: TextSource, presentationStyle: string): TextRun[] {
  const master = source.master;
  const isTable = xml.startsWith("<p:graphicFrame");
  const placeholder = isTable ? undefined : placeholderOf(xml);
  const title = !isTable && isTitleElement(xml);
  const inheritedShapes = placeholder
    ? [findPlaceholder(source.layoutXml, placeholder), findPlaceholder(master?.xml ?? "", placeholder)]
    : [];
  const styles = [
    isTable ? "" : section(xml, "a:lstStyle"),
    ...inheritedShapes.map((shape) => section(shape ?? "", "a:lstStyle"))
  ];
  const masterStyles = section(master?.xml ?? "", "p:txStyles");
  const defaults = !placeholder
    ? [presentationStyle, section(masterStyles, "p:otherStyle")]
    : [section(masterStyles, title ? "p:titleStyle" : UTILITY_PLACEHOLDERS.has(placeholder.type) ? "p:otherStyle" : "p:bodyStyle")];
  const reference = xml.match(/<a:fontRef\b[^>]*\bidx="(major|minor)"(?:[^>]*\/>|[^>]*>([\s\S]*?)<\/a:fontRef>)/u);
  const referenceStyle = reference ? `<a:solidFill>${reference[2] ?? ""}</a:solidFill>` : "";
  const themePrefix = title || reference?.[1] === "major" ? "+mj-" : "+mn-";
  const fontScale = Number(xml.match(/<a:normAutofit\b[^>]*\bfontScale="(\d+)"/u)?.[1] ?? 100_000) / 100_000;

  const output: TextRun[] = [];
  for (const paragraph of xml.matchAll(/<a:p(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/a:p>/g)) {
    const level = Number(paragraph[1]!.match(/<a:pPr\b[^>]*\blvl="(\d)"/u)?.[1] ?? 0) + 1;
    const inherited = [
      ...styles.map((style) => levelDefaults(style, level)),
      referenceStyle,
      ...(isTable ? [] : defaults.map((style) => levelDefaults(style, level)))
    ];
    for (const run of paragraph[1]!.matchAll(/<a:(r|fld)\b[^>]*(?<!\/)>([\s\S]*?)<\/a:\1>/g)) {
      const text = decodeXml(run[2]!.match(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/u)?.[1] ?? "");
      if (!text.trim()) {
        continue;
      }
      const chain = [run[2]!.match(/<a:rPr\b(?:[^>]*?\/>|[^>]*>[\s\S]*?<\/a:rPr>)/u)?.[0] ?? "", ...inherited];
      const size = Number(chain.map((entry) => entry.match(/<a:(?:rPr|defRPr)\b[^>]*\bsz="(\d+)"/u)?.[1]).find(Boolean) ?? 1800) / 100;
      const fontFor = (slot: "latin" | "ea", fallback: string) => resolveFont(master, chain
        .map((entry) => entry.match(new RegExp(`<a:${slot}\\b[^>]*\\btypeface="([^"]+)"`, "u"))?.[1])
        .find(Boolean) ?? fallback);
      const fonts = [
        NON_CJK_CHARACTER.test(text) ? fontFor("latin", `${themePrefix}lt`) : undefined,
        CJK_CHARACTER.test(text) ? fontFor("ea", `${themePrefix}ea`) : undefined
      ].filter((font): font is string => Boolean(font));
      const color = chain.map(textColor).find(Boolean) ?? (isTable ? undefined : { kind: "schemeClr", value: "tx1" });
      output.push({
        size: Math.round(size * fontScale * 100) / 100,
        fonts,
        color: color ? resolveColor(master, color.kind, color.value) : undefined
      });
    }
  }
  return output;
}

function record(map: Map<string, BrandEvidence[]>, values: string[], evidence: BrandEvidence): void {
  for (const value of new Set(values)) {
    const list = map.get(value) ?? [];
    list.push(evidence);
    map.set(value, list);
  }
}

function collectSource(
  source: TextSource,
  presentationStyle: string,
  usage: Usage,
  titleSizes: SizeSample[],
  bodySizes: SizeSample[]
): void {
  const base = { origin: source.origin, part: source.part, ...(source.slide ? { slide: source.slide } : {}) };
  for (const match of source.xml.matchAll(LEAF_ELEMENT)) {
    const xml = match[0];
    if (isHidden(xml)) {
      continue;
    }
    const raw = rawId(xml);
    const evidence: BrandEvidence = { ...base, ...(raw ? { shapeId: source.shapeId(raw) } : {}) };
    const runs = textRuns(xml, source, presentationStyle);
    record(usage.colors, [...visibleColors(xml, source.master), ...runs.flatMap((run) => run.color ? [run.color] : [])], evidence);
    record(usage.fonts, runs.flatMap((run) => run.fonts), evidence);
    if (runs.length > 0 && !UTILITY_PLACEHOLDERS.has(placeholderOf(xml)?.type ?? "")) {
      (isTitleElement(xml) ? titleSizes : bodySizes).push({ size: Math.min(...runs.map((run) => run.size)), evidence });
    }
  }
  record(usage.colors, elementColors(section(source.xml, "p:bg"), source.master), base);
}

// Master and layout decorations are drawn on every slide; their placeholders only style slide text.
function collectDecorations(
  xml: string,
  origin: "layout" | "master",
  part: string,
  master: Master | null,
  presentationStyle: string,
  usage: Usage
): void {
  const source: TextSource = { origin: "layout", part, xml: "", master, layoutXml: "", shapeId: (raw) => `sh${raw}` };
  for (const match of xml.matchAll(LEAF_ELEMENT)) {
    if (placeholderOf(match[0]) || isHidden(match[0])) {
      continue;
    }
    const raw = rawId(match[0]);
    const evidence: BrandEvidence = { origin, part, ...(raw ? { shapeId: `sh${raw}` } : {}) };
    const runs = textRuns(match[0], source, presentationStyle);
    record(usage.colors, [...visibleColors(match[0], master), ...runs.flatMap((run) => run.color ? [run.color] : [])], evidence);
    record(usage.fonts, runs.flatMap((run) => run.fonts), evidence);
  }
  record(usage.colors, elementColors(section(xml, "p:bg"), master), { origin, part });
}

function uniqueEvidence(items: BrandEvidence[]): BrandEvidence[] {
  const order = { slide: 0, layout: 1, master: 2, theme: 3 };
  const unique = new Map(items.map((item) => [`${item.part}|${item.slide ?? ""}|${item.shapeId ?? ""}`, item]));
  return [...unique.values()].sort((left, right) => order[left.origin] - order[right.origin]
    || (left.slide ?? 0) - (right.slide ?? 0));
}

function candidate(
  field: BrandField,
  value: BrandCandidate["value"],
  status: BrandCandidate["status"],
  reason: string,
  evidence: BrandEvidence[]
): BrandCandidate {
  const unique = uniqueEvidence(evidence);
  return { field, value, status, reason, evidenceCount: unique.length, evidence: unique.slice(0, MAX_EVIDENCE) };
}

function declarationCandidates(
  field: BrandField,
  themes: Theme[],
  declaredValues: (theme: Theme) => Iterable<string>,
  usage: Map<string, BrandEvidence[]>,
  listUnused: (value: string, theme: Theme) => boolean
): BrandCandidate[] {
  const declared = new Map<string, Theme[]>();
  for (const theme of themes) {
    for (const value of new Set(declaredValues(theme))) {
      declared.set(value, [...declared.get(value) ?? [], theme]);
    }
  }
  const output: BrandCandidate[] = [];
  for (const [value, owners] of declared) {
    const used = usage.get(value) ?? [];
    if (used.length === 0 && !owners.some((theme) => listUnused(value, theme))) {
      continue;
    }
    const evidence: BrandEvidence[] = [...used, ...owners.map((theme) => ({ origin: "theme" as const, part: theme.part }))];
    if (owners.length !== themes.length) {
      output.push(candidate(field, value, "needs-review", "Declared by only some of the themes in this deck.", evidence));
    } else if (used.length === 0) {
      output.push(candidate(field, value, "needs-review", "Declared in the theme but not used by any visible text or shape.", evidence));
    } else {
      output.push(candidate(field, value, "confirmed", "Declared in the theme and used in the deck.", evidence));
    }
  }
  for (const [value, evidence] of usage) {
    if (!declared.has(value)) {
      output.push(candidate(field, value, "needs-review", "Applied directly but not declared in the theme.", evidence));
    }
  }
  return output;
}

function declaredSize(master: Master, style: "titleStyle" | "bodyStyle"): number | undefined {
  const body = section(master.xml, `p:${style}`);
  const levels = style === "titleStyle" ? [1] : [1, 2, 3, 4, 5, 6, 7, 8, 9];
  const sizes = levels
    .map((level) => Number(levelDefaults(body, level).match(/\bsz="(\d+)"/u)?.[1] ?? Number.NaN) / 100)
    .filter((size) => size >= 6 && size <= 144);
  return sizes.length > 0 ? Math.min(...sizes) : undefined;
}

function sizeCandidates(
  field: BrandField,
  masters: Master[],
  style: "titleStyle" | "bodyStyle",
  observed: SizeSample[]
): BrandCandidate[] {
  const declared = masters.flatMap((master) => {
    const size = declaredSize(master, style);
    if (size === undefined) {
      return [];
    }
    const placeholder = findPlaceholder(master.xml, { type: style === "titleStyle" ? "title" : "body", idx: undefined });
    const shapeId = placeholder ? `sh${rawId(placeholder)}` : undefined;
    return [{ size, evidence: { origin: "master" as const, part: master.part, ...(shapeId ? { shapeId } : {}) } }];
  });
  const values = [...new Set(declared.map((entry) => entry.size))];
  const masterEvidence = (size: number) => declared.filter((entry) => entry.size === size).map((entry) => entry.evidence);
  const minimum = observed.length > 0 ? Math.min(...observed.map((entry) => entry.size)) : undefined;
  const minimumEvidence = observed.filter((entry) => entry.size === minimum).map((entry) => entry.evidence);
  if (values.length === 1 && (minimum === undefined || minimum >= values[0]!)) {
    return [candidate(field, values[0]!, "confirmed", "Declared in the slide master and no text uses a smaller size.",
      [...minimumEvidence, ...masterEvidence(values[0]!)])];
  }
  const output = values.map((size) => candidate(field, size, "needs-review",
    values.length > 1 ? "Slide masters declare different sizes." : "Declared in the slide master, but some text is smaller.",
    masterEvidence(size)));
  if (minimum !== undefined && !values.includes(minimum)) {
    output.push(candidate(field, minimum, "needs-review",
      "Smallest effective size observed; observation alone does not define the brand minimum.", minimumEvidence));
  }
  return output;
}

function marginOf(boxes: Box[]): SafeMargin {
  const round = (value: number) => Math.round(value * 10_000) / 10_000;
  return {
    left: round(Math.min(...boxes.map((box) => box.x))),
    right: round(1 - Math.max(...boxes.map((box) => box.x + box.w))),
    top: round(Math.min(...boxes.map((box) => box.y))),
    bottom: round(1 - Math.max(...boxes.map((box) => box.y + box.h)))
  };
}

function marginCandidates(
  masters: Master[],
  content: Array<{ box: Box; evidence: BrandEvidence }>,
  canvas: { width: number; height: number }
): BrandCandidate[] {
  const distinct = new Map<string, { margin: SafeMargin; evidence: BrandEvidence[] }>();
  for (const master of masters) {
    const placeholders = [...master.xml.matchAll(LEAF_ELEMENT)].flatMap((match) => {
      const type = placeholderOf(match[0])?.type;
      const box = type && !UTILITY_PLACEHOLDERS.has(type) ? xfrmBox(match[0], canvas) : undefined;
      return box ? [{ box, shapeId: `sh${rawId(match[0])}` }] : [];
    });
    if (placeholders.length > 0) {
      const margin = marginOf(placeholders.map((entry) => entry.box));
      const key = JSON.stringify(margin);
      distinct.set(key, {
        margin,
        evidence: [...distinct.get(key)?.evidence ?? [],
          ...placeholders.map((entry) => ({ origin: "master" as const, part: master.part, shapeId: entry.shapeId }))]
      });
    }
  }
  if (distinct.size === 0) {
    return content.length === 0 ? [] : [candidate("layout.safeMargin", marginOf(content.map((entry) => entry.box)), "needs-review",
      "No slide master placeholder positions; derived only from slide content.", content.map((entry) => entry.evidence))];
  }
  return [...distinct.values()].map(({ margin, evidence }) => {
    const outside = content.filter(({ box }) => box.x < margin.left - MARGIN_TOLERANCE
      || box.y < margin.top - MARGIN_TOLERANCE
      || box.x + box.w > 1 - margin.right + MARGIN_TOLERANCE
      || box.y + box.h > 1 - margin.bottom + MARGIN_TOLERANCE);
    const reason = !Object.values(margin).every((value) => value >= 0 && value <= 0.45)
      ? "Master placeholders extend beyond the supported margin range."
      : distinct.size > 1
        ? "Slide masters declare different placeholder areas."
        : outside.length > 0 ? "Some slide content extends outside the master placeholder area." : "";
    return candidate("layout.safeMargin", margin, reason ? "needs-review" : "confirmed",
      reason || "Bounds of the slide master title and body placeholders contain all slide content.",
      [...outside.map((entry) => entry.evidence), ...evidence]);
  });
}

export async function extractBrandFromPptx(bytes: Uint8Array): Promise<BrandExtraction> {
  const native = await scanPptxNative(bytes, { left: 0, right: 0, top: 0, bottom: 0 });
  const files = unzipSync(bytes) as PackageFiles;
  const canvas = native.canvas;
  const presentationStyle = section(partXml(files, "ppt/presentation.xml"), "p:defaultTextStyle");
  const masters = new Map<string, Master>();
  const masterFor = (part: string) => {
    const master = masters.get(part) ?? parseMaster(files, part);
    masters.set(part, master);
    return master;
  };

  const usage: Usage = { fonts: new Map(), colors: new Map() };
  const titleSizes: SizeSample[] = [];
  const bodySizes: SizeSample[] = [];
  const content: Array<{ box: Box; evidence: BrandEvidence }> = [];
  const addContent = (box: Box, evidence: BrandEvidence) => {
    const accentBar = box.w >= 0.98 && box.h <= 0.02;
    if (box.w * box.h < 0.7 && !accentBar) {
      content.push({ box, evidence });
    }
  };
  const layouts = new Map<string, Master | null>();

  const visibleUnits = native.units.filter((unit) => !unit.hidden);
  for (const unit of visibleUnits) {
    const layoutPart = relatedPart(files, unit.sourcePath, "slideLayout");
    const masterPart = relatedPart(files, layoutPart, "slideMaster");
    const master = masterPart ? masterFor(masterPart) : null;
    if (layoutPart) {
      layouts.set(layoutPart, master);
    }
    const shapeId = (raw: string) => unit.shapes.find((shape) => shape.id.endsWith(`-sh${raw}`))?.id ?? `s${unit.index}-sh${raw}`;
    const source: TextSource = {
      origin: "slide",
      part: unit.sourcePath,
      slide: unit.index,
      xml: partXml(files, unit.sourcePath),
      master,
      layoutXml: partXml(files, layoutPart),
      shapeId
    };
    collectSource(source, presentationStyle, usage, titleSizes, bodySizes);

    const slideRelations = relationships(files, unit.sourcePath);
    for (const match of source.xml.matchAll(LEAF_ELEMENT)) {
      const chartId = match[0].match(/<c:chart\b[^>]*\br:id="([^"]+)"/u)?.[1];
      const chartPart = chartId ? slideRelations.find((entry) => entry.id === chartId)?.target : undefined;
      if (chartPart) {
        const evidence: BrandEvidence = { origin: "slide", part: chartPart, slide: unit.index, shapeId: shapeId(rawId(match[0])) };
        record(usage.fonts, elementFonts(partXml(files, chartPart), master), evidence);
        record(usage.colors, elementColors(partXml(files, chartPart), master), evidence);
      }
    }

    const evidenceFor = (id: string): BrandEvidence => ({ origin: "slide", part: unit.sourcePath, slide: unit.index, shapeId: id });
    for (const shape of unit.shapes) {
      if (!UTILITY_PLACEHOLDERS.has(String(shape.metrics?.placeholderType ?? ""))) {
        addContent(shape.box, evidenceFor(shape.id));
      }
    }
    for (const element of unscannedElements(files, unit.sourcePath, canvas)) {
      if (element.box && !UTILITY_PLACEHOLDERS.has(element.placeholderType ?? "")) {
        addContent(element.box, evidenceFor(shapeId(element.rawId)));
      }
    }
  }

  const presentationMasters = relationships(files, "ppt/presentation.xml")
    .filter((entry) => entry.type === "slideMaster" && files[entry.target]);
  if (masters.size === 0) {
    presentationMasters.forEach((entry) => masterFor(entry.target));
  }
  const usedMasters = [...masters.values()];
  if (visibleUnits.length === 0) {
    // A template without slides shows its design through the layout placeholders.
    for (const master of usedMasters) {
      for (const entry of relationships(files, master.part).filter((item) => item.type === "slideLayout")) {
        layouts.set(entry.target, master);
        const xml = partXml(files, entry.target);
        collectSource({
          origin: "layout",
          part: entry.target,
          xml,
          master,
          layoutXml: "",
          shapeId: (raw) => `sh${raw}`
        }, presentationStyle, usage, titleSizes, bodySizes);
        for (const match of xml.matchAll(LEAF_ELEMENT)) {
          const type = placeholderOf(match[0])?.type;
          const box = type && !UTILITY_PLACEHOLDERS.has(type) ? xfrmBox(match[0], canvas) : undefined;
          if (box) {
            addContent(box, { origin: "layout", part: entry.target, shapeId: `sh${rawId(match[0])}` });
          }
        }
      }
    }
  }
  if (visibleUnits.length === 0 && usedMasters.length === 0) {
    throw new Error("SLIDEX_EXTRACT_NO_CONTENT: No slides or slide masters found.");
  }
  for (const [part, master] of layouts) {
    collectDecorations(partXml(files, part), "layout", part, master, presentationStyle, usage);
  }
  for (const master of usedMasters) {
    collectDecorations(master.xml, "master", master.part, master, presentationStyle, usage);
  }

  let themes = usedMasters.flatMap((master) => master.theme ? [master.theme] : []);
  if (themes.length === 0) {
    themes = relationships(files, "ppt/presentation.xml")
      .filter((entry) => entry.type === "theme" && files[entry.target])
      .map((entry) => parseTheme(files, entry.target));
  }
  themes = [...new Map(themes.map((theme) => [theme.part, theme])).values()];

  const candidates = [
    ...declarationCandidates("typography.allowedFontFamilies", themes, (theme) => theme.fonts.values(), usage.fonts, () => true),
    ...sizeCandidates("typography.minTitleFontSizePt", usedMasters, "titleStyle", titleSizes),
    ...sizeCandidates("typography.minBodyFontSizePt", usedMasters, "bodyStyle", bodySizes),
    ...declarationCandidates("palette.allowedHex", themes, (theme) => theme.colors.values(), usage.colors,
      (value, theme) => [...theme.colors].some(([slot, hex]) => hex === value && !slot.toLowerCase().includes("hlink"))),
    ...marginCandidates(usedMasters, content, canvas)
  ];

  const confirmed = (field: BrandField) => candidates
    .filter((entry) => entry.field === field && entry.status === "confirmed")
    .map((entry) => entry.value);
  const fonts = confirmed("typography.allowedFontFamilies") as string[];
  const title = confirmed("typography.minTitleFontSizePt")[0] as number | undefined;
  const body = confirmed("typography.minBodyFontSizePt")[0] as number | undefined;
  const colors = confirmed("palette.allowedHex") as string[];
  const margin = confirmed("layout.safeMargin")[0] as SafeMargin | undefined;
  const typography = {
    ...(fonts.length > 0 ? { allowedFontFamilies: fonts } : {}),
    ...(title !== undefined ? { minTitleFontSizePt: title } : {}),
    ...(body !== undefined ? { minBodyFontSizePt: body } : {})
  };
  const config: SlidexConfig = {
    version: 1,
    ...(Object.keys(typography).length > 0 ? { typography } : {}),
    ...(colors.length > 0 ? { palette: { allowedHex: colors } } : {}),
    ...(margin ? { layout: { safeMargin: margin } } : {})
  };
  validateSlidexConfig(config);

  return {
    sourceHash: createHash("sha256").update(bytes).digest("hex"),
    config,
    needsReview: candidates.some((entry) => entry.status === "needs-review"),
    unconfirmedFields: FIELDS.filter((field) => confirmed(field).length === 0),
    candidates
  };
}
