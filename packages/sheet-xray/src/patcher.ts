import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { ScanResult } from "@ai-in-the-loop/xray-core";

export interface SheetPatchOptions {
  autoFitColumns?: boolean;
  fitPageWidth?: boolean;
  freezeHeader?: boolean;
  apply?: boolean;
  outputPath?: string;
}

export interface SheetPatchChange {
  kind: "columnWidth" | "pageFit" | "freezeHeader";
  sheet: string;
  sourcePath: string;
  column?: number;
  beforeWidth?: number;
  afterWidth?: number;
}

export interface SheetPatchResult {
  schemaVersion: "1.0.0";
  status: "preview" | "applied" | "unchanged" | "rejected";
  targetHash: string;
  outputHash?: string;
  outputPath?: string;
  changeCount: number;
  changes: SheetPatchChange[];
  reason: string;
}

function numberAttribute(element: string, name: string): number | undefined {
  const match = new RegExp(`\\b${name}="([^"]+)"`, "i").exec(element);
  if (!match?.[1]) return undefined;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : undefined;
}

function recommendationMap(report: ScanResult): Map<string, Map<number, number>> {
  const result = new Map<string, Map<number, number>>();
  for (const finding of report.anomalies) {
    if (finding.code !== "CELL_TEXT_CLIPPING_ESTIMATED") continue;
    const column = Number(finding.evidence.column);
    const width = Number(finding.evidence.recommendedColumnWidth);
    const sourcePath = report.units.find((unit) => unit.index === finding.unitIndex)?.sourcePath;
    if (!sourcePath || !Number.isInteger(column) || column < 1 || !Number.isFinite(width) || width <= 0) continue;
    const columns = result.get(sourcePath) ?? new Map<number, number>();
    columns.set(column, Math.max(columns.get(column) ?? 0, width));
    result.set(sourcePath, columns);
  }
  return result;
}

function formatWidth(width: number): string {
  return Number(width.toFixed(1)).toString();
}

function patchColumnTag(tag: string, segmentMin: number, segmentMax: number, width: number): string {
  const closingLength = tag.trimEnd().endsWith("/>") ? 2 : 1;
  const extras = tag
    .slice(4, tag.length - closingLength)
    .replace(/\s+(min|max|width|customWidth|bestFit)="[^"]*"/gi, "")
    .trim();
  const suffix = extras ? ` ${extras}` : "";
  return `<col min="${segmentMin}" max="${segmentMax}" width="${formatWidth(width)}" customWidth="1"${suffix}/>`;
}

function patchColumnWidths(
  xml: string,
  sourcePath: string,
  sheet: string,
  recommendations: Map<number, number>
): { xml: string; changes: SheetPatchChange[] } {
  const changes: SheetPatchChange[] = [];
  const remaining = new Map(recommendations);
  const patchTag = (tag: string): string => {
    const minimum = numberAttribute(tag, "min");
    const maximum = numberAttribute(tag, "max");
    const currentWidth = numberAttribute(tag, "width") ?? 8.43;
    if (minimum === undefined || maximum === undefined) return tag;
    const matching = [...remaining.entries()].filter(([column]) => column >= minimum && column <= maximum);
    if (matching.length === 0) return tag;

    const boundaries = new Set<number>([minimum, maximum + 1]);
    for (const [column] of matching) {
      boundaries.add(column);
      boundaries.add(column + 1);
    }
    const points = [...boundaries].sort((left, right) => left - right);
    let rendered = "";
    for (let index = 0; index < points.length - 1; index += 1) {
      const start = points[index]!;
      const end = points[index + 1]! - 1;
      if (end < start) continue;
      const recommendation = Math.max(...matching
        .filter(([column]) => column >= start && column <= end)
        .map(([, width]) => width), 0);
      const afterWidth = Math.max(currentWidth, recommendation);
      if (recommendation > currentWidth && start === end) {
        changes.push({
          kind: "columnWidth",
          sheet,
          sourcePath,
          column: start,
          beforeWidth: currentWidth,
          afterWidth
        });
      }
      rendered += patchColumnTag(tag, start, end, afterWidth);
    }
    for (const [column] of matching) remaining.delete(column);
    return rendered;
  };

  const colsPattern = /<cols\b[^>]*>[\s\S]*?<\/cols>/i;
  let patchedXml = xml.replace(colsPattern, (block) => block.replace(/<col\b[^>]*\/?>(?![^<]*<\/col>)/g, patchTag));
  if (remaining.size > 0) {
    const newTags = [...remaining.entries()]
      .sort(([left], [right]) => left - right)
      .map(([column, width]) => {
        changes.push({
          kind: "columnWidth",
          sheet,
          sourcePath,
          column,
          beforeWidth: 8.43,
          afterWidth: width
        });
        return `<col min="${column}" max="${column}" width="${formatWidth(width)}" customWidth="1"/>`;
      })
      .join("");
    if (colsPattern.test(patchedXml)) {
      patchedXml = patchedXml.replace(/<\/cols>/i, `${newTags}</cols>`);
    } else {
      patchedXml = patchedXml.replace(/<sheetData\b/i, `<cols>${newTags}</cols><sheetData`);
    }
  }
  return { xml: patchedXml, changes };
}

function upsertAttribute(tag: string, name: string, value: string): string {
  const attribute = new RegExp(`\\s${name}="[^"]*"`, "i");
  if (attribute.test(tag)) return tag.replace(attribute, ` ${name}="${value}"`);
  return tag.replace(/\s*\/>$/, ` ${name}="${value}"/>`);
}

function patchPageFit(xml: string): { xml: string; changed: boolean } {
  let patched = xml;
  if (/<pageSetUpPr\b[^>]*\bfitToPage="1"[^>]*\/>/i.test(patched)) {
    // The property block is already enabled.
  } else if (/<pageSetUpPr\b[^>]*\/>/i.test(patched)) {
    patched = patched.replace(/<pageSetUpPr\b[^>]*\/>/i, (tag) => upsertAttribute(tag, "fitToPage", "1"));
  } else if (/<sheetPr\b[^>]*\/>/i.test(patched)) {
    patched = patched.replace(/<sheetPr\b[^>]*\/>/i, '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>');
  } else if (/<sheetPr\b[^>]*>[\s\S]*?<\/sheetPr>/i.test(patched)) {
    patched = patched.replace(/<\/sheetPr>/i, '<pageSetUpPr fitToPage="1"/></sheetPr>');
  } else {
    patched = patched.replace(/(<worksheet\b[^>]*>)/i, '$1<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>');
  }

  const pageSetup = /<pageSetup\b[^>]*\/>/i.exec(patched);
  if (pageSetup) {
    let updated = upsertAttribute(pageSetup[0], "fitToWidth", "1");
    updated = upsertAttribute(updated, "fitToHeight", "0");
    if (updated !== pageSetup[0]) patched = patched.replace(pageSetup[0], updated);
  } else {
    patched = patched.replace(/<\/worksheet>/i, '<pageSetup fitToWidth="1" fitToHeight="0"/></worksheet>');
  }
  return { xml: patched, changed: patched !== xml };
}

function patchFreezeHeader(xml: string): { xml: string; changed: boolean } {
  if (/<pane\b/i.test(xml)) return { xml, changed: false };
  const pane = '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>';
  if (/<sheetView\b[^>]*\/>/i.test(xml)) {
    return {
      xml: xml.replace(/<sheetView\b([^>]*)\/>/i, (_tag, attributes: string) => `<sheetView${attributes}>${pane}</sheetView>`),
      changed: true
    };
  }
  if (/<sheetView\b[^>]*>/.test(xml)) {
    return {
      xml: xml.replace(/<sheetView\b[^>]*>/i, (tag) => `${tag}${pane}`),
      changed: true
    };
  }
  const views = `<sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews>`;
  if (/<\/sheetPr>/i.test(xml)) {
    return { xml: xml.replace(/<\/sheetPr>/i, `</sheetPr>${views}`), changed: true };
  }
  return {
    xml: xml.replace(/(<worksheet\b[^>]*>)/i, `$1${views}`),
    changed: true
  };
}

export async function patchSheet(
  targetPath: string,
  report: ScanResult,
  options: SheetPatchOptions = {}
): Promise<SheetPatchResult> {
  const resolvedTarget = path.resolve(targetPath);
  const original = await readFile(resolvedTarget);
  const targetHash = createHash("sha256").update(original).digest("hex");
  if (report.targetHash !== targetHash) {
    return {
      schemaVersion: "1.0.0",
      status: "rejected",
      targetHash,
      changeCount: 0,
      changes: [],
      reason: "The scan report is stale and does not match the target workbook."
    };
  }
  if (!options.autoFitColumns && !options.fitPageWidth && !options.freezeHeader) {
    return {
      schemaVersion: "1.0.0",
      status: "unchanged",
      targetHash,
      changeCount: 0,
      changes: [],
      reason: "No deterministic patch option was enabled."
    };
  }

  const entries = unzipSync(original);
  const recommendations = recommendationMap(report);
  const changes: SheetPatchChange[] = [];
  const visibleUnits = report.units.filter((unit) => !unit.hidden);
  const sourcePaths = new Set<string>([
    ...(options.autoFitColumns ? recommendations.keys() : []),
    ...((options.fitPageWidth || options.freezeHeader) ? visibleUnits.map((unit) => unit.sourcePath) : [])
  ]);
  for (const sourcePath of sourcePaths) {
    const entry = entries[sourcePath];
    if (!entry) throw new Error(`Worksheet part is missing: ${sourcePath}`);
    const unit = report.units.find((item) => item.sourcePath === sourcePath);
    const sheet = unit?.name ?? sourcePath;
    let patchedXml = strFromU8(entry);
    if (options.autoFitColumns && recommendations.has(sourcePath)) {
      const columns = patchColumnWidths(
        patchedXml,
        sourcePath,
        sheet,
        recommendations.get(sourcePath)!
      );
      patchedXml = columns.xml;
      changes.push(...columns.changes);
    }
    if (options.fitPageWidth && unit && !unit.hidden) {
      const pageFit = patchPageFit(patchedXml);
      patchedXml = pageFit.xml;
      if (pageFit.changed) changes.push({ kind: "pageFit", sheet, sourcePath });
    }
    if (options.freezeHeader && unit && !unit.hidden) {
      const freeze = patchFreezeHeader(patchedXml);
      patchedXml = freeze.xml;
      if (freeze.changed) changes.push({ kind: "freezeHeader", sheet, sourcePath });
    }
    entries[sourcePath] = strToU8(patchedXml);
  }

  if (changes.length === 0) {
    return {
      schemaVersion: "1.0.0",
      status: "unchanged",
      targetHash,
      changeCount: 0,
      changes,
      reason: "The workbook already satisfies the deterministic layout recommendations."
    };
  }

  if (!options.apply) {
    return {
      schemaVersion: "1.0.0",
      status: "preview",
      targetHash,
      changeCount: changes.length,
      changes,
      reason: "Deterministic worksheet layout changes are ready for explicit application."
    };
  }

  if (!options.outputPath) {
    throw new Error("An explicit outputPath is required when applying a patch.");
  }
  const outputPath = path.resolve(options.outputPath);
  const patched = zipSync(entries);
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, patched);
  return {
    schemaVersion: "1.0.0",
    status: "applied",
    targetHash,
    outputHash: createHash("sha256").update(patched).digest("hex"),
    outputPath,
    changeCount: changes.length,
    changes,
    reason: "Applied deterministic worksheet layout changes."
  };
}
