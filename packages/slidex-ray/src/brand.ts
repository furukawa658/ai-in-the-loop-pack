import { createHash } from "node:crypto";
import type { ArtifactShape, ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { strFromU8, unzipSync } from "fflate";
import type { PaletteConfig, SlidexConfig } from "./config.js";
import type { QualityProfile } from "./scanner.js";

const EMU_PER_POINT = 12_700;
const FULLWIDTH_PATTERN = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/u;
const DEFAULT_PLACEHOLDERS = [
  { label: "unfinished marker", pattern: /\b(?:TBD|TODO|FIXME|WIP|XXX)\b/iu },
  { label: "template variable", pattern: /\{\{[^}]+\}\}/u },
  { label: "template variable", pattern: /\$\{[^}]+\}/u },
  { label: "unresolved placeholder", pattern: /<(?:INSERT|TODO|TBD)[^>]*>/iu },
  { label: "lorem ipsum", pattern: /lorem\s+ipsum/iu },
  { label: "Japanese PowerPoint prompt", pattern: /(?:タイトル|テキスト|サブタイトル)を入力(?:してください)?/u },
  { label: "Japanese dummy text", pattern: /(?:サンプルテキスト|ここに文章が入ります|ダミーテキスト)/u }
];

export interface TextBudget {
  currentChars: number;
  targetMaxChars: number;
  reductionNeeded: number;
  cjkRatio: number;
  unit: "weighted-chars";
}

export interface ExtractedDeckBrand {
  fontFamilies: string[];
  topHexColors: string[];
  minObservedBodyPt: number;
  minObservedTitlePt: number;
}

export function measureWeightedChars(text: string): {
  rawLength: number;
  weightedLength: number;
  cjkRatio: number;
} {
  let rawLength = 0;
  let weightedLength = 0;
  let cjkCount = 0;
  for (const character of text) {
    if (character === "\r" || character === "\n") {
      continue;
    }
    rawLength += 1;
    if (FULLWIDTH_PATTERN.test(character)) {
      weightedLength += 1;
      cjkCount += 1;
    } else {
      weightedLength += 0.55;
    }
  }
  return {
    rawLength,
    weightedLength: Math.round(weightedLength * 10) / 10,
    cjkRatio: rawLength === 0 ? 0 : Math.round((cjkCount / rawLength) * 100) / 100
  };
}

export function calculateTextBudget(
  shape: ArtifactShape,
  canvas: { width: number; height: number },
  minimumFontSizePt: number
): TextBudget | null {
  const text = shape.text ?? "";
  if (!text.trim()) {
    return null;
  }
  const metricFontSize = Number(shape.metrics?.fontSizePt ?? 0);
  const metricMinimum = Number(shape.metrics?.minFontSizePt ?? 0);
  const effectiveFontPt = metricMinimum > 0 ? Math.max(metricMinimum, minimumFontSizePt) : Math.max(metricFontSize, minimumFontSizePt);
  if (effectiveFontPt <= 0) {
    return null;
  }
  const innerWidthPt = Math.max(1, shape.box.w * canvas.width / EMU_PER_POINT);
  const innerHeightPt = Math.max(effectiveFontPt * 1.2, shape.box.h * canvas.height / EMU_PER_POINT);
  const maxLines = Math.max(1, Math.floor(innerHeightPt / (effectiveFontPt * 1.2)));
  const charsPerLine = Math.max(1, Math.floor((innerWidthPt / effectiveFontPt) * 0.9));
  const explicitBreaks = (text.match(/\r?\n/g) ?? []).length;
  const usableLines = Math.max(1, maxLines - Math.floor(explicitBreaks * 0.5));
  const stats = measureWeightedChars(text);
  const averageWeight = stats.rawLength === 0 ? 1 : stats.weightedLength / stats.rawLength;
  const targetMaxChars = Math.max(1, Math.floor((charsPerLine * usableLines) / averageWeight));
  return {
    currentChars: stats.rawLength,
    targetMaxChars,
    reductionNeeded: Math.max(0, stats.rawLength - targetMaxChars),
    cjkRatio: stats.cjkRatio,
    unit: "weighted-chars"
  };
}

export function placeholderAnomalies(
  units: ScanResult["units"],
  profile: QualityProfile,
  config: SlidexConfig | null
): XrayAnomaly[] {
  if (config?.delivery?.enableDefaultPlaceholders === false && !config.delivery.forbiddenPatterns?.length) {
    return [];
  }
  const customPatterns = (config?.delivery?.forbiddenPatterns ?? []).map((pattern) => ({
    label: "configured forbidden pattern",
    pattern: new RegExp(pattern, "u")
  }));
  const patterns = [
    ...(config?.delivery?.enableDefaultPlaceholders === false ? [] : DEFAULT_PLACEHOLDERS),
    ...customPatterns
  ];
  const output: XrayAnomaly[] = [];
  for (const unit of units) {
    for (const shape of unit.shapes) {
      const text = shape.text ?? "";
      for (const candidate of patterns) {
        const match = candidate.pattern.exec(text);
        if (!match) {
          continue;
        }
        const start = Math.max(0, (match.index ?? 0) - 20);
        const end = Math.min(text.length, (match.index ?? 0) + match[0].length + 20);
        output.push(createPlaceholderAnomaly(unit.index, shape, profile, candidate.label, match[0], `${start > 0 ? "..." : ""}${text.slice(start, end)}${end < text.length ? "..." : ""}`));
        break;
      }
    }
  }
  return output;
}

function createPlaceholderAnomaly(
  slide: number,
  shape: ArtifactShape,
  profile: QualityProfile,
  label: string,
  matchedPattern: string,
  snippet: string
): XrayAnomaly {
  return {
    id: `${slide}-${shape.id}-delivery-placeholder`,
    code: "SLD-DLV-004",
    severity: profile === "plan" ? "warning" : "error",
    unitIndex: slide,
    targetIds: [shape.id],
    message: `${shape.name} contains an unresolved ${label}.`,
    evidence: { profile, matchedPattern, snippet, repairability: "agent-rewrite-required" },
    region: shape.box,
    remediationHint: "Rewrite the text with the placeholder resolved and apply it with replace_text."
  };
}

function srgbToLinear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function labPivot(value: number): number {
  return value > 0.008856 ? Math.cbrt(value) : (7.787 * value) + (16 / 116);
}

function hexToLab(hex: string): [number, number, number] {
  const red = srgbToLinear(Number.parseInt(hex.slice(1, 3), 16) / 255);
  const green = srgbToLinear(Number.parseInt(hex.slice(3, 5), 16) / 255);
  const blue = srgbToLinear(Number.parseInt(hex.slice(5, 7), 16) / 255);
  const x = (red * 0.4124564 + green * 0.3575761 + blue * 0.1804375) / 0.95047;
  const y = (red * 0.2126729 + green * 0.7151522 + blue * 0.072175) / 1.0;
  const z = (red * 0.0193339 + green * 0.119192 + blue * 0.9503041) / 1.08883;
  const fx = labPivot(x);
  const fy = labPivot(y);
  const fz = labPivot(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function deltaE76(left: string, right: string): number {
  const [l1, a1, b1] = hexToLab(left);
  const [l2, a2, b2] = hexToLab(right);
  return Math.sqrt((l1 - l2) ** 2 + (a1 - a2) ** 2 + (b1 - b2) ** 2);
}

export function nearestAllowedColor(
  actualHex: string,
  palette: PaletteConfig | undefined
): { nearestAllowedHex: string; deltaE: number } | null {
  const allowed = palette?.allowedHex;
  if (!allowed?.length) {
    return null;
  }
  const actual = `#${actualHex.replace(/^#/, "").toUpperCase()}`;
  let nearestAllowedHex = allowed[0]!;
  let deltaE = Number.POSITIVE_INFINITY;
  for (const candidate of allowed) {
    const candidateDelta = deltaE76(actual, candidate);
    if (candidateDelta < deltaE) {
      nearestAllowedHex = candidate;
      deltaE = candidateDelta;
    }
  }
  return { nearestAllowedHex, deltaE: Math.round(deltaE * 100) / 100 };
}

const CJK_FONT_PATTERN = /(gothic|mincho|mingcho|meiryo|yu\s*gothic|yu\s*mincho|hiragino|noto\s*sans\s*(?:jp|cjk|kr|sc|tc)|biz\s*ud|ms\s*p?gothic|ms\s*p?mincho|malgun|yahei|simsun|ゴシック|明朝|メイリオ|游)/iu;

export function isCjkFontName(fontName: string): boolean {
  return CJK_FONT_PATTERN.test(fontName);
}

function normalizeFontName(value: string): string {
  return value.trim().replace(/[\s_]+/g, " ").toLowerCase();
}

const FONT_ALIASES: Record<string, string[]> = {
  "yu gothic": ["Yu Gothic UI", "Yu Gothic"],
  "游ゴシック": ["Yu Gothic UI", "Yu Gothic"],
  meiyrio: ["Meiryo UI", "Meiryo"],
  "meiryo": ["Meiryo UI", "Meiryo"],
  "メイリオ": ["Meiryo UI", "Meiryo"],
  "ms pgothic": ["Meiryo UI", "Yu Gothic UI", "BIZ UDPGothic"],
  "ｍｓ ｐゴシック": ["Meiryo UI", "Yu Gothic UI", "BIZ UDPGothic"],
  calibri: ["Segoe UI", "Arial", "Calibri"],
  helvetica: ["Arial", "Segoe UI", "Helvetica Neue"],
  "times new roman": ["Georgia", "Times New Roman", "Segoe UI"]
};

export function resolveAllowedFont(
  actualFont: string,
  allowedFonts: string[]
): { fontFamily: string; confidence: "exact-alias" | "script-primary" | "global-primary" } | null {
  const allowedNormalized = new Map(allowedFonts.map((font) => [normalizeFontName(font), font]));
  if (allowedNormalized.has(normalizeFontName(actualFont))) {
    return null;
  }
  const aliases = FONT_ALIASES[normalizeFontName(actualFont)] ?? [];
  for (const alias of aliases) {
    const match = allowedNormalized.get(normalizeFontName(alias));
    if (match) {
      return { fontFamily: match, confidence: "exact-alias" };
    }
  }
  const scriptFonts = allowedFonts.filter((font) => isCjkFontName(font) === isCjkFontName(actualFont));
  if (scriptFonts[0]) {
    return { fontFamily: scriptFonts[0], confidence: "script-primary" };
  }
  return allowedFonts[0]
    ? { fontFamily: allowedFonts[0], confidence: "global-primary" }
    : null;
}

export function computeTextHash(text: string): string {
  return `sha256:${createHash("sha256").update(text.replace(/\r\n/g, "\n"), "utf8").digest("hex")}`;
}

function decodeXml(value: string): string {
  return value
    .replace(/&#(x[0-9a-f]+|\d+);/giu, (match, encoded: string) => {
      const number = encoded.toLowerCase().startsWith("x")
        ? Number.parseInt(encoded.slice(1), 16)
        : Number.parseInt(encoded, 10);
      return Number.isFinite(number) ? String.fromCodePoint(number) : match;
    })
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function slideShapeXml(xml: string, rawShapeId: string): string {
  const shape = [...xml.matchAll(/<p:sp\b[^>]*>[\s\S]*?<\/p:sp>/g)]
    .find((match) => new RegExp(`<p:cNvPr\\b[^>]*\\bid="${rawShapeId}"`).test(match[0]));
  return shape?.[0] ?? "";
}

export function indexShapeColors(
  bytes: Uint8Array,
  units: ScanResult["units"]
): Map<string, Array<{ hex: string; target: "shape" | "text" }>> {
  const files = unzipSync(bytes) as Record<string, Uint8Array>;
  const index = new Map<string, Array<{ hex: string; target: "shape" | "text" }>>();
  for (const unit of units) {
    const xmlBytes = files[unit.sourcePath];
    if (!xmlBytes) {
      continue;
    }
    const slideXml = strFromU8(xmlBytes);
    for (const shape of unit.shapes) {
      const rawId = shape.id.match(/-sh(.+)$/)?.[1];
      if (!rawId) {
        continue;
      }
      const shapeXml = slideShapeXml(slideXml, rawId);
      const textXml = shapeXml.match(/<p:txBody\b[^>]*>[\s\S]*?<\/p:txBody>/u)?.[0] ?? "";
      const shapeOnlyXml = textXml ? shapeXml.replace(textXml, "") : shapeXml;
      const colors: Array<{ hex: string; target: "shape" | "text" }> = [];
      for (const match of shapeOnlyXml.matchAll(/<a:srgbClr\b[^>]*\bval="([0-9a-f]{6})"/giu)) {
        colors.push({ hex: `#${match[1]!.toUpperCase()}`, target: "shape" });
      }
      for (const match of textXml.matchAll(/<a:srgbClr\b[^>]*\bval="([0-9a-f]{6})"/giu)) {
        colors.push({ hex: `#${match[1]!.toUpperCase()}`, target: "text" });
      }
      index.set(`${unit.index}:${shape.id}`, colors);
    }
  }
  return index;
}

function parseThemeFonts(xml: string): Map<string, string> {
  const output = new Map<string, string>();
  const major = xml.match(/<a:majorFont\b[^>]*>([\s\S]*?)<\/a:majorFont>/u)?.[1] ?? "";
  const minor = xml.match(/<a:minorFont\b[^>]*>([\s\S]*?)<\/a:minorFont>/u)?.[1] ?? "";
  for (const [body, prefix] of [[major, "+mj-"], [minor, "+mn-"]] as const) {
    for (const slot of ["latin", "ea", "cs"] as const) {
      const typeface = body.match(new RegExp(`<a:${slot}\\b[^>]*\\btypeface="([^"]+)"`, "u"))?.[1];
      if (typeface) {
        output.set(`${prefix}${slot === "latin" ? "lt" : slot}`, decodeXml(typeface));
      }
    }
  }
  return output;
}

export function extractBrandFromPptx(bytes: Uint8Array): ExtractedDeckBrand {
  const files = unzipSync(bytes) as Record<string, Uint8Array>;
  const slideEntries = Object.keys(files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/iu.test(name))
    .sort((left, right) => Number(left.match(/slide(\d+)/iu)?.[1] ?? 0) - Number(right.match(/slide(\d+)/iu)?.[1] ?? 0));
  if (slideEntries.length === 0) {
    throw new Error("SLIDEX_EXTRACT_NO_SLIDES: No slide XML files found.");
  }
  const theme = files["ppt/theme/theme1.xml"] ? parseThemeFonts(strFromU8(files["ppt/theme/theme1.xml"]!)) : new Map<string, string>();
  const fonts = new Map<string, number>();
  const colors = new Map<string, number>();
  let minimumBody = Number.POSITIVE_INFINITY;
  let minimumTitle = Number.POSITIVE_INFINITY;
  for (const entry of slideEntries) {
    const xml = strFromU8(files[entry]!);
    for (const match of xml.matchAll(/<a:(?:latin|ea)\b[^>]*\btypeface="([^"]+)"/gu)) {
      const raw = decodeXml(match[1]!);
      const resolved = theme.get(raw) ?? raw;
      if (!resolved.startsWith("+")) {
        fonts.set(resolved, (fonts.get(resolved) ?? 0) + 1);
      }
    }
    for (const match of xml.matchAll(/<a:srgbClr\b[^>]*\bval="([0-9a-f]{6})"/giu)) {
      const color = `#${match[1]!.toUpperCase()}`;
      colors.set(color, (colors.get(color) ?? 0) + 1);
    }
    for (const shape of xml.matchAll(/<p:sp\b[^>]*>[\s\S]*?<\/p:sp>/gu)) {
      const title = /<p:ph\b[^>]*(?:\btype="(?:title|ctrTitle)")/u.test(shape[0]);
      for (const size of shape[0].matchAll(/<a:(?:rPr|defRPr|endParaRPr)\b[^>]*\bsz="(\d+)"/gu)) {
        const points = Number(size[1]) / 100;
        if (points < 6 || points > 144) {
          continue;
        }
        if (title) {
          minimumTitle = Math.min(minimumTitle, points);
        } else {
          minimumBody = Math.min(minimumBody, points);
        }
      }
    }
  }
  const fontFamilies = [...fonts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, 6)
    .map(([font]) => font);
  const topHexColors = [...colors.entries()]
    .map(([color, count]) => {
      const channels = [color.slice(1, 3), color.slice(3, 5), color.slice(5, 7)].map((part) => Number.parseInt(part, 16));
      const spread = Math.max(...channels) - Math.min(...channels);
      return { color, score: spread < 12 ? count * 0.4 : count };
    })
    .sort((left, right) => right.score - left.score || left.color.localeCompare(right.color))
    .slice(0, 6)
    .map((entry) => entry.color);
  return {
    fontFamilies,
    topHexColors,
    minObservedBodyPt: Number.isFinite(minimumBody) ? Math.round(minimumBody) : 11,
    minObservedTitlePt: Number.isFinite(minimumTitle) ? Math.round(minimumTitle) : 20
  };
}
