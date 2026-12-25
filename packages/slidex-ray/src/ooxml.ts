import { strFromU8 } from "fflate";

export type PackageFiles = Record<string, Uint8Array>;

export interface Relationship {
  id: string;
  type: string;
  target: string;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const LEAF_ELEMENT = /<p:(sp|cxnSp|graphicFrame|pic)\b[^>]*(?<!\/)>[\s\S]*?<\/p:\1>/g;

export function attribute(element: string, name: string): string | undefined {
  return element.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`, "u"))?.[1];
}

export function decodeXml(value: string): string {
  return value
    .replace(/&#(x[0-9a-f]+|\d+);/giu, (match, encoded: string) => {
      const number = encoded.toLowerCase().startsWith("x")
        ? Number.parseInt(encoded.slice(1), 16)
        : Number.parseInt(encoded, 10);
      return Number.isFinite(number) && number <= 0x10ffff ? String.fromCodePoint(number) : match;
    })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

export function partXml(files: PackageFiles, part: string | undefined): string {
  const bytes = part ? files[part] : undefined;
  return bytes ? strFromU8(bytes) : "";
}

function resolvePart(sourcePart: string, target: string): string {
  const combined = target.startsWith("/")
    ? target.slice(1)
    : `${sourcePart.slice(0, sourcePart.lastIndexOf("/") + 1)}${target}`;
  const parts: string[] = [];
  for (const segment of combined.split("/")) {
    if (segment === "..") {
      parts.pop();
    } else if (segment && segment !== ".") {
      parts.push(segment);
    }
  }
  return parts.join("/");
}

export function relationships(files: PackageFiles, part: string): Relationship[] {
  const slash = part.lastIndexOf("/");
  const xml = partXml(files, `${part.slice(0, slash)}/_rels/${part.slice(slash + 1)}.rels`);
  return [...xml.matchAll(/<Relationship\b[^>]*>/g)].map((match) => ({
    id: attribute(match[0], "Id") ?? "",
    type: attribute(match[0], "Type")?.split("/").at(-1) ?? "",
    target: resolvePart(part, attribute(match[0], "Target") ?? "")
  }));
}

export function relatedPart(files: PackageFiles, part: string | undefined, type: string): string | undefined {
  return part ? relationships(files, part).find((entry) => entry.type === type)?.target : undefined;
}

export function themeFontMap(xml: string): Map<string, string> {
  const fonts = new Map<string, string>();
  for (const [tag, prefix] of [["majorFont", "+mj-"], ["minorFont", "+mn-"]] as const) {
    const body = xml.match(new RegExp(`<a:${tag}\\b[^>]*>([\\s\\S]*?)</a:${tag}>`, "u"))?.[1] ?? "";
    const latin = body.match(/<a:latin\b[^>]*\btypeface="([^"]*)"/u)?.[1];
    const eastAsian = body.match(/<a:ea\b[^>]*\btypeface="([^"]*)"/u)?.[1]
      || body.match(/<a:font\b[^>]*\bscript="Jpan"[^>]*\btypeface="([^"]*)"/u)?.[1];
    if (latin) {
      fonts.set(`${prefix}lt`, decodeXml(latin));
    }
    if (eastAsian) {
      fonts.set(`${prefix}ea`, decodeXml(eastAsian));
    }
  }
  return fonts;
}

export function rawId(elementXml: string): string {
  return elementXml.match(/<p:cNvPr\b[^>]*\bid="(\d+)"/u)?.[1] ?? "";
}

export function placeholderOf(elementXml: string): { type: string; idx: string | undefined } | undefined {
  const tag = elementXml.match(/<p:ph\b[^>]*>/u)?.[0];
  return tag ? { type: attribute(tag, "type") ?? "obj", idx: attribute(tag, "idx") } : undefined;
}

function placeholderFamily(type: string): string {
  if (type === "ctrTitle") {
    return "title";
  }
  return type === "obj" || type === "subTitle" ? "body" : type;
}

export function findPlaceholder(
  xml: string,
  placeholder: { type: string; idx: string | undefined }
): string | undefined {
  const candidates = [...xml.matchAll(LEAF_ELEMENT)]
    .map((match) => ({ xml: match[0], placeholder: placeholderOf(match[0]) }))
    .filter((entry) => entry.placeholder);
  return (candidates.find((entry) => placeholder.idx !== undefined && entry.placeholder!.idx === placeholder.idx)
    ?? candidates.find((entry) => placeholderFamily(entry.placeholder!.type) === placeholderFamily(placeholder.type)))?.xml;
}

export function xfrmBox(xml: string, canvas: { width: number; height: number }): Box | undefined {
  const transform = xml.match(/<([ap]):xfrm\b[^>]*(?<!\/)>[\s\S]*?<\/\1:xfrm>/u)?.[0];
  const offset = transform?.match(/<a:off\b[^>]*>/u)?.[0];
  const extent = transform?.match(/<a:ext\b[^>]*>/u)?.[0];
  if (!offset || !extent) {
    return undefined;
  }
  return {
    x: Number(attribute(offset, "x")) / canvas.width,
    y: Number(attribute(offset, "y")) / canvas.height,
    w: Number(attribute(extent, "cx")) / canvas.width,
    h: Number(attribute(extent, "cy")) / canvas.height
  };
}

export function splitGroups(xml: string): { outside: string; inside: string } {
  let depth = 0;
  let outside = "";
  let inside = "";
  let cursor = 0;
  for (const match of xml.matchAll(/<(\/?)p:grpSp(?=[\s>])[^>]*>/g)) {
    const segment = xml.slice(cursor, match.index);
    if (depth === 0) {
      outside += segment;
    } else {
      inside += segment;
    }
    depth += match[1] ? -1 : 1;
    cursor = match.index + match[0].length;
  }
  return { outside: outside + xml.slice(cursor), inside };
}

export interface UnscannedElement {
  rawId: string;
  name: string;
  kind: "image" | "object";
  placeholderType: string | undefined;
  box: Box | undefined;
}

// Layout and master shapes that PowerPoint draws behind every slide.
export function decorationElements(
  files: PackageFiles,
  slidePart: string,
  canvas: { width: number; height: number }
): UnscannedElement[] {
  const layoutPart = relatedPart(files, slidePart, "slideLayout");
  const parts = [layoutPart, relatedPart(files, layoutPart, "slideMaster")];
  return parts.flatMap((part) => [...partXml(files, part).matchAll(LEAF_ELEMENT)].flatMap((match) => {
    const box = placeholderOf(match[0]) || /<p:cNvPr\b[^>]*\bhidden="(?:1|true)"/u.test(match[0])
      ? undefined
      : xfrmBox(match[0], canvas);
    return box ? [{
      rawId: rawId(match[0]),
      name: decodeXml(match[0].match(/<p:cNvPr\b[^>]*\bname="([^"]*)"/u)?.[1] ?? "decoration"),
      kind: match[1] === "pic" ? "image" as const : "object" as const,
      placeholderType: undefined,
      box
    }] : [];
  }));
}

// Elements the scanner does not report (pictures, inherited placeholders, zero-size lines, SmartArt, fallbacks).
export function unscannedElements(
  files: PackageFiles,
  slidePart: string,
  canvas: { width: number; height: number }
): UnscannedElement[] {
  const layoutPart = relatedPart(files, slidePart, "slideLayout");
  const layoutXml = partXml(files, layoutPart);
  const masterXml = partXml(files, relatedPart(files, layoutPart, "slideMaster"));
  const inherited = (elementXml: string) => {
    const placeholder = placeholderOf(elementXml);
    if (!placeholder) {
      return undefined;
    }
    for (const xml of [layoutXml, masterXml]) {
      const match = findPlaceholder(xml, placeholder);
      const box = match ? xfrmBox(match, canvas) : undefined;
      if (box) {
        return box;
      }
    }
    return undefined;
  };
  const describe = (elementXml: string, box: Box | undefined): UnscannedElement => ({
    rawId: rawId(elementXml),
    name: decodeXml(elementXml.match(/<p:cNvPr\b[^>]*\bname="([^"]*)"/u)?.[1] ?? "element"),
    kind: elementXml.startsWith("<p:pic") ? "image" : "object",
    placeholderType: placeholderOf(elementXml)?.type,
    box
  });

  const slideXml = partXml(files, slidePart);
  const alternates = [...slideXml.matchAll(/<mc:AlternateContent\b[^>]*>[\s\S]*?<\/mc:AlternateContent>/g)]
    .map((match) => match[0].match(/<mc:Choice\b[^>]*>([\s\S]*?)<\/mc:Choice>/u)?.[1] ?? "");
  const { outside, inside } = splitGroups(slideXml.replace(/<mc:AlternateContent\b[^>]*>[\s\S]*?<\/mc:AlternateContent>/g, ""));
  const output: UnscannedElement[] = [];
  for (const match of outside.matchAll(LEAF_ELEMENT)) {
    const own = xfrmBox(match[0], canvas);
    const kind = match[1];
    if (kind === "pic") {
      output.push(describe(match[0], own ?? inherited(match[0])));
    } else if (!own) {
      if (placeholderOf(match[0])) {
        output.push(describe(match[0], inherited(match[0])));
      }
    } else if (own.w <= 0 || own.h <= 0
      || (kind === "graphicFrame" && !match[0].includes("<a:tbl") && !match[0].includes("<c:chart"))) {
      output.push(describe(match[0], own));
    }
  }
  for (const match of inside.matchAll(LEAF_ELEMENT)) {
    if (match[1] === "pic" || (!xfrmBox(match[0], canvas) && placeholderOf(match[0]))) {
      output.push(describe(match[0], undefined));
    }
  }
  for (const choice of alternates) {
    for (const match of choice.matchAll(LEAF_ELEMENT)) {
      output.push(describe(match[0], xfrmBox(match[0], canvas)));
    }
  }
  return output;
}
