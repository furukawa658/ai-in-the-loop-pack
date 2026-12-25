import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { normalizeFormulaToR1C1 } from "./formula.js";
import { scanSheet } from "./scanner.js";
import { scanXlsxNative, type NativeScanShape, type NativeScanUnit } from "./native.js";
import { boundsLabel, workbookPrintAreas, type SheetPrintArea } from "./tracer.js";
export { normalizeFormulaToR1C1 } from "./formula.js";

export interface SheetMapOptions {
  includeHidden?: boolean;
  nativeWasmPath?: string;
  headerSampleLimit?: number;
}

export interface SheetFormulaPattern {
  formula: string;
  count: number;
  exampleCells: string[];
}

export interface MappedSheet {
  name: string;
  hidden: boolean;
  sourcePath: string;
  usedRange?: string;
  cellCount: number;
  formulaCount: number;
  headers: string[];
  mergedRanges: string[];
  printAreas: string[];
  formulaPatterns: SheetFormulaPattern[];
  referencesHiddenSheets: boolean;
}

export interface SheetMapResult {
  schemaVersion: "1.0.0";
  domain: "sheet-xray-map";
  targetPath: string;
  targetHash: string;
  sheetCount: number;
  namedRanges: string[];
  hasExternalLinks: boolean;
  hasMacros: boolean;
  sheets: MappedSheet[];
}

function columnLetters(index: number): string {
  let result = "";
  let value = index;
  while (value > 0) {
    value -= 1;
    result = String.fromCharCode(65 + value % 26) + result;
    value = Math.floor(value / 26);
  }
  return result;
}

function formulaPatterns(shapes: NativeScanShape[]): SheetFormulaPattern[] {
  const groups = new Map<string, NativeScanShape[]>();
  for (const shape of shapes) {
    if (!shape.formula) continue;
    const normalized = normalizeFormulaToR1C1(shape.formula, shape.metrics.column, shape.metrics.row);
    const matches = groups.get(normalized) ?? [];
    matches.push(shape);
    groups.set(normalized, matches);
  }
  return [...groups.entries()]
    .map(([formula, matches]) => ({
      formula,
      count: matches.length,
      exampleCells: matches.slice(0, 5).map((shape) => shape.metrics.address)
    }))
    .sort((left, right) => right.count - left.count || left.formula.localeCompare(right.formula));
}

function usedRange(shapes: NativeScanShape[]): string | undefined {
  if (shapes.length === 0) return undefined;
  const rows = shapes.map((shape) => shape.metrics.row);
  const columns = shapes.map((shape) => shape.metrics.column);
  return `${columnLetters(Math.min(...columns))}${Math.min(...rows)}:${columnLetters(Math.max(...columns))}${Math.max(...rows)}`;
}

function referencesHiddenSheets(unit: NativeScanUnit, hiddenNames: Set<string>): boolean {
  const hiddenPattern = [...hiddenNames].map((name) => new RegExp(`(?:'${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}'|${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})!`, "i"));
  return unit.shapes.some((shape) => hiddenPattern.some((pattern) => pattern.test(shape.formula)));
}

function mappedSheet(unit: NativeScanUnit, hiddenNames: Set<string>, headerLimit: number, printAreas: SheetPrintArea[]): MappedSheet {
  const firstRow = Math.min(...unit.shapes.map((shape) => shape.metrics.row));
  const headers = unit.shapes
    .filter((shape) => shape.metrics.row === firstRow)
    .sort((left, right) => left.metrics.column - right.metrics.column)
    .slice(0, headerLimit)
    .map((shape) => shape.text.replace(/\s+/g, " ").trim().slice(0, 120));
  return {
    name: unit.name,
    hidden: unit.hidden,
    sourcePath: unit.sourcePath,
    usedRange: usedRange(unit.shapes),
    cellCount: unit.shapes.length,
    formulaCount: unit.shapes.filter((shape) => shape.metrics.hasFormula).length,
    headers,
    mergedRanges: unit.mergeRanges,
    printAreas: printAreas.filter((area) => area.sheet === unit.name).map(boundsLabel),
    formulaPatterns: formulaPatterns(unit.shapes),
    referencesHiddenSheets: referencesHiddenSheets(unit, hiddenNames)
  };
}

function workbookMetadata(entries: Record<string, Uint8Array>): { namedRanges: string[]; hasMacros: boolean; printAreas: SheetPrintArea[] } {
  const workbookBytes = entries["xl/workbook.xml"];
  const workbook = workbookBytes ? strFromU8(workbookBytes) : "";
  const namedRanges = [...workbook.matchAll(/<definedName\b[^>]*\bname="([^"]+)"[^>]*>/g)]
    .map((match) => match[1]!)
    .filter((name) => !name.startsWith("_xlnm."));
  return {
    namedRanges,
    printAreas: workbookPrintAreas(workbook),
    hasMacros: Object.keys(entries).some((entry) => /vbaProject\.bin$/i.test(entry))
  };
}

async function mapXlsx(targetPath: string, options: SheetMapOptions, bytes: Uint8Array): Promise<SheetMapResult> {
  const entries = unzipSync(bytes);
  const native = await scanXlsxNative(bytes, options.nativeWasmPath);
  const hiddenNames = new Set(native.units.filter((unit) => unit.hidden).map((unit) => unit.name));
  const visibleUnits = options.includeHidden === false
    ? native.units.filter((unit) => !unit.hidden)
    : native.units;
  const metadata = workbookMetadata(entries);
  return {
    schemaVersion: "1.0.0",
    domain: "sheet-xray-map",
    targetPath: path.resolve(targetPath),
    targetHash: createHash("sha256").update(bytes).digest("hex"),
    sheetCount: visibleUnits.length,
    namedRanges: metadata.namedRanges,
    hasExternalLinks: Object.keys(entries).some((entry) => entry.startsWith("xl/externalLinks/")),
    hasMacros: metadata.hasMacros,
    sheets: visibleUnits.map((unit) => mappedSheet(unit, hiddenNames, options.headerSampleLimit ?? 20, metadata.printAreas))
  };
}

async function mapCsv(targetPath: string, bytes: Uint8Array): Promise<SheetMapResult> {
  const report = await scanSheet(targetPath);
  const unit = report.units[0];
  const shapes = unit?.shapes ?? [];
  const firstRow = Math.min(...shapes.map((shape) => shape.metrics?.row as number));
  return {
    schemaVersion: "1.0.0",
    domain: "sheet-xray-map",
    targetPath: path.resolve(targetPath),
    targetHash: createHash("sha256").update(bytes).digest("hex"),
    sheetCount: unit ? 1 : 0,
    namedRanges: [],
    hasExternalLinks: false,
    hasMacros: false,
    sheets: unit ? [{
      name: unit.name,
      hidden: false,
      sourcePath: unit.sourcePath,
      usedRange: usedRange(shapes.map((shape) => ({
        id: shape.id,
        name: shape.name,
        text: shape.text ?? "",
        formula: (shape.text ?? "").startsWith("=") ? (shape.text ?? "").slice(1) : "",
        columnWidth: 8.43,
        metrics: {
          address: String(shape.metrics?.address ?? ""),
          row: Number(shape.metrics?.row ?? 0),
          column: Number(shape.metrics?.column ?? 0),
          valueType: String(shape.metrics?.valueType ?? "str"),
          hasFormula: Boolean(shape.metrics?.hasFormula)
        }
      }))),
      cellCount: shapes.length,
      formulaCount: shapes.filter((shape) => shape.metrics?.hasFormula).length,
      headers: shapes
        .filter((shape) => shape.metrics?.row === firstRow)
        .map((shape) => (shape.text ?? "").slice(0, 120)),
      mergedRanges: [],
      printAreas: [],
      formulaPatterns: [],
      referencesHiddenSheets: false
    }] : []
  };
}

export async function mapSheet(targetPath: string, options: SheetMapOptions = {}): Promise<SheetMapResult> {
  const resolved = path.resolve(targetPath);
  const bytes = await readFile(resolved);
  const extension = path.extname(resolved).toLowerCase();
  if (extension === ".xlsx") return mapXlsx(resolved, options, bytes);
  if (extension === ".csv") return mapCsv(resolved, bytes);
  throw new Error(`Unsupported spreadsheet format: ${extension || "(none)"}.`);
}
