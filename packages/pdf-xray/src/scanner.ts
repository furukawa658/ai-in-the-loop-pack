import { createHash } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFString, StandardFonts } from "pdf-lib";
import type { ArtifactUnit, ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";

export interface PdfScanOptions { maxBytes?: number; safeMarginPt?: number; minEffectiveDpi?: number }
export interface PdfRepairResult { before: ScanResult; after: ScanResult; modified: boolean; actions: string[] }
const standardFonts = new Set<string>(Object.values(StandardFonts));
const placeholderTitles = new Set(["", "untitled", "document", "presentation", "microsoft word", "libreoffice", "weasyprint", "reportlab"]);
function hash(bytes: Buffer): string { return createHash("sha256").update(bytes).digest("hex"); }
function anomaly(code: string, severity: XrayAnomaly["severity"], unitIndex: number, message: string, evidence: XrayAnomaly["evidence"] = {}): XrayAnomaly { return { id: `${code}-${unitIndex}-${message}`, code, severity, unitIndex, targetIds: [], message, evidence }; }
function embeddedFont(font: PDFDict, pdf: PDFDocument): { name: string; subtype: string; embedded: boolean; cjk: boolean; hasToUnicode: boolean } {
  const rawName = font.lookupMaybe(PDFName.of("BaseFont"), PDFName)?.decodeText() ?? "Unknown";
  const name = rawName.replace(/^[A-Z]{6}\+/, "");
  const subtype = font.lookupMaybe(PDFName.of("Subtype"), PDFName)?.decodeText() ?? "Unknown";
  const cjk = subtype === "Type0" || /CJK|CID|Gothic|Mincho|Meiryo|Yu |Hiragino|NotoSans|NotoSerif|SimSun|SimHei|Malgun/i.test(name);
  let descriptor: PDFDict | undefined;
  if (subtype === "Type0") {
    const descendants = font.lookupMaybe(PDFName.of("DescendantFonts"), PDFArray);
    const candidate = descendants?.size() ? pdf.context.lookup(descendants.get(0)) : undefined;
    if (candidate instanceof PDFDict) descriptor = candidate.lookupMaybe(PDFName.of("FontDescriptor"), PDFDict);
  } else descriptor = font.lookupMaybe(PDFName.of("FontDescriptor"), PDFDict);
  const embedded = standardFonts.has(name) || Boolean(descriptor && (descriptor.has(PDFName.of("FontFile")) || descriptor.has(PDFName.of("FontFile2")) || descriptor.has(PDFName.of("FontFile3"))));
  return { name, subtype, embedded, cjk, hasToUnicode: font.has(PDFName.of("ToUnicode")) };
}
function contentBuffers(pdf: PDFDocument, page: ReturnType<PDFDocument["getPages"]>[number]): PDFRawStream[] {
  const streams: PDFRawStream[] = [];
  const contents = page.node.get(PDFName.of("Contents"));
  const resolved = contents ? pdf.context.lookup(contents) : undefined;
  if (resolved instanceof PDFRawStream) streams.push(resolved);
  if (resolved instanceof PDFArray) for (let index = 0; index < resolved.size(); index += 1) { const stream = pdf.context.lookup(resolved.get(index)); if (stream instanceof PDFRawStream) streams.push(stream); }
  return streams;
}
function numberValue(value: unknown): number { return value instanceof PDFNumber ? value.asNumber() : 0; }
function pageLinks(pdf: PDFDocument, page: ReturnType<PDFDocument["getPages"]>[number]): string[] {
  const output: string[] = [];
  const annotations = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
  if (!annotations) return output;
  for (let index = 0; index < annotations.size(); index += 1) {
    const annotation = pdf.context.lookup(annotations.get(index));
    if (!(annotation instanceof PDFDict)) continue;
    const action = annotation.lookupMaybe(PDFName.of("A"), PDFDict);
    const uri = action?.get(PDFName.of("URI"));
    if (uri instanceof PDFString) output.push(uri.decodeText());
  }
  return output;
}
function suspiciousUri(uri: string): boolean { return /^file:\/\//i.test(uri) || /^[A-Za-z]:\\/.test(uri) || /^https?:\/\/(?:example\.(?:com|org|net)|localhost)(?:\/|$)/i.test(uri) || !/^(?:https?:|mailto:|tel:|#)/i.test(uri); }
function rawContentText(stream: PDFRawStream): string { return Buffer.from(stream.getContents()).toString("latin1"); }
function scanPage(pdf: PDFDocument, page: ReturnType<PDFDocument["getPages"]>[number], pageIndex: number, options: PdfScanOptions): XrayAnomaly[] {
  const findings: XrayAnomaly[] = [];
  const unitIndex = pageIndex;
  const streams = contentBuffers(pdf, page);
  const drawable = streams.some((stream) => rawContentText(stream).length > 0);
  if (!drawable) findings.push(anomaly("PDF-003", "warning", unitIndex, `Page ${pageIndex + 1} has no content stream data and may be blank.`, { page: pageIndex + 1 }));
  const resources = page.node.lookupMaybe(PDFName.of("Resources"), PDFDict);
  const fonts = resources?.lookupMaybe(PDFName.of("Font"), PDFDict);
  if (fonts) for (const [, reference] of fonts.entries()) {
    const font = pdf.context.lookup(reference);
    if (!(font instanceof PDFDict)) continue;
    const audit = embeddedFont(font, pdf);
    if (!audit.embedded) findings.push(anomaly("PDF-001", "error", unitIndex, `Font '${audit.name}' is not embedded.`, { page: pageIndex + 1, font: audit.name, subtype: audit.subtype }));
    else if (audit.cjk && !audit.hasToUnicode) findings.push(anomaly("PDF-001", "warning", unitIndex, `CJK font '${audit.name}' lacks a /ToUnicode map.`, { page: pageIndex + 1, font: audit.name }));
  }
  for (const uri of pageLinks(pdf, page)) if (suspiciousUri(uri)) findings.push(anomaly("PDF-005", "warning", unitIndex, `Suspicious or machine-local PDF link: ${uri}`, { page: pageIndex + 1, uri }));
  const content = streams.map(rawContentText).join("\n");
  const width = page.getWidth();
  const height = page.getHeight();
  const safeMargin = options.safeMarginPt ?? 18;
  for (const match of content.matchAll(/(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+Tm/g)) {
    const x = Number(match[5]);
    const y = Number(match[6]);
    if (x < safeMargin || x > width - safeMargin || y < safeMargin || y > height - safeMargin) findings.push(anomaly("PDF-002", "error", unitIndex, `A text matrix origin exceeds the safe page boundary on page ${pageIndex + 1}.`, { page: pageIndex + 1, x, y, safeMarginPt: safeMargin }));
  }
  const xObjects = resources?.lookupMaybe(PDFName.of("XObject"), PDFDict);
  if (xObjects) for (const [name, reference] of xObjects.entries()) {
    const image = pdf.context.lookup(reference);
    if (!(image instanceof PDFRawStream)) continue;
    if (image.dict.lookupMaybe(PDFName.of("Subtype"), PDFName)?.decodeText() !== "Image") continue;
    const nativeWidth = numberValue(image.dict.get(PDFName.of("Width")));
    const nativeHeight = numberValue(image.dict.get(PDFName.of("Height")));
    const escapedName = name.decodeText().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const transform = new RegExp(`(-?\\d+(?:\\.\\d+)?)\\s+0\\s+0\\s+(-?\\d+(?:\\.\\d+)?)\\s+[-\\d.]+\\s+[-\\d.]+\\s+cm\\s+/${escapedName}\\s+Do`).exec(content);
    if (!transform) continue;
    const renderedWidth = Math.abs(Number(transform[1] ?? 0));
    const renderedHeight = Math.abs(Number(transform[2] ?? 0));
    if (!renderedWidth || !renderedHeight || !nativeWidth || !nativeHeight) continue;
    const effectiveDpi = Math.min(nativeWidth / (renderedWidth / 72), nativeHeight / (renderedHeight / 72));
    if (effectiveDpi < (options.minEffectiveDpi ?? 110)) findings.push(anomaly("PDF-007", "warning", unitIndex, `Raster image '${name.decodeText()}' is displayed at approximately ${Math.round(effectiveDpi)} DPI.`, { page: pageIndex + 1, image: name.decodeText(), effectiveDpi, nativeWidth, nativeHeight, renderedWidth, renderedHeight }));
  }
  return findings;
}
export async function scanPdf(filePath: string, options: PdfScanOptions = {}): Promise<ScanResult> {
  const absolute = path.resolve(filePath);
  if (path.extname(absolute).toLowerCase() !== ".pdf") throw new Error("PDF-X-RAY accepts .pdf files only.");
  const info = await stat(absolute);
  const maxBytes = options.maxBytes ?? 64 * 1024 * 1024;
  if (info.size > maxBytes) throw new Error(`PDF exceeds maxBytes (${info.size} > ${maxBytes}).`);
  const bytes = await readFile(absolute);
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  const pages = pdf.getPages();
  const anomalies = pages.flatMap((page, index) => scanPage(pdf, page, index, options));
  const metadata = { title: pdf.getTitle() ?? "", author: pdf.getAuthor() ?? "", creator: pdf.getCreator() ?? "" };
  if (placeholderTitles.has(metadata.title.trim().toLowerCase())) anomalies.push(anomaly("PDF-006", "info", 0, "PDF title is empty or generated from a placeholder value.", { title: metadata.title }));
  if (metadata.author || /[/\\]Users[/\\]|administrator|root|admin/i.test(metadata.creator)) anomalies.push(anomaly("PDF-006", "info", 0, "PDF metadata exposes an author or machine-derived creator.", { author: metadata.author, creator: metadata.creator }));
  const units: ArtifactUnit[] = pages.map((page, index) => ({ index, name: `page-${index + 1}`, hidden: false, sourcePath: absolute, shapes: [], }));
  return { schemaVersion: "1.0.0", scanId: `pdf-${hash(bytes).slice(0, 12)}`, domain: "pdf", provider: "PDF-X-RAY", targetPath: absolute, targetHash: hash(bytes), scannedAt: new Date().toISOString(), canvas: pages[0] ? { width: pages[0].getWidth(), height: pages[0].getHeight(), aspectRatio: pages[0].getWidth() / pages[0].getHeight() } : undefined, summary: { targetCount: units.length, errorCount: anomalies.filter((item) => item.severity === "error").length, warningCount: anomalies.filter((item) => item.severity === "warning").length, infoCount: anomalies.filter((item) => item.severity === "info").length }, units, anomalies };
}
export async function repairPdf(filePath: string, options: PdfScanOptions = {}): Promise<PdfRepairResult> {
  const before = await scanPdf(filePath, options);
  const bytes = await readFile(filePath);
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  const actions: string[] = [];
  const blankPages = before.anomalies.filter((item) => item.code === "PDF-003").map((item) => Number(item.evidence.page) - 1).filter((index) => index >= 0).sort((left, right) => right - left);
  for (const index of blankPages) if (pdf.getPageCount() > 1) { pdf.removePage(index); actions.push(`PDF-003: removed blank page ${index + 1}`); }
  if (before.anomalies.some((item) => item.code === "PDF-006")) {
    pdf.setTitle(path.basename(filePath, path.extname(filePath)));
    pdf.setAuthor("");
    pdf.setCreator("PDF-X-RAY");
    actions.push("PDF-006: normalized title and removed author metadata");
  }
  if (actions.length) await writeFile(filePath, await pdf.save());
  return { before, after: await scanPdf(filePath, options), modified: actions.length > 0, actions };
}
