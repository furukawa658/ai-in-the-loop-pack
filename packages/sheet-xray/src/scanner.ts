import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type {
  ArtifactShape,
  ArtifactUnit,
  EvidenceValue,
  ScanResult,
  XrayAnomaly
} from "@ai-in-the-loop/xray-core";
import { decodeCsv } from "./encoding.js";
import { normalizeFormulaToR1C1, parseFormulaReferences } from "./formula.js";
import { scanXlsxNative } from "./native.js";

interface InternalCell extends ArtifactShape {
  address: string;
  row: number;
  column: number;
  columnWidth: number;
  formula: string;
  value: string;
  valueType: string;
  alignment?: { horizontal: string; wrap: boolean; shrink: boolean };
}

interface SheetLayout {
  mergeRanges: string[];
  columns: Array<{ min: number; max: number; width: number; hidden: boolean }>;
  defaultColumnWidth: number;
}

export interface SheetScanOptions {
  includeHidden?: boolean;
  csvDelimiter?: string;
  defaultColumnWidth?: number;
  nativeWasmPath?: string;
}

const DEFAULT_COLUMN_WIDTH = 8.43;
const MAX_COLUMN = 16_384;
const TEXT_VALUE_TYPES = ["s", "str", "inlineStr"];
const NUMERIC_TEXT = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;
const FORMULA_ERROR_CODES = ["#REF!", "#NAME?", "#VALUE!", "#DIV/0!", "#N/A", "#NUM!", "#SPILL!", "#CALC!"];

function columnNumber(letters: string): number {
  let result = 0;
  for (const char of letters.toUpperCase()) {
    result = result * 26 + char.charCodeAt(0) - 64;
  }
  return result;
}

function addressParts(address: string): { column: number; row: number } | undefined {
  const match = /^\$?([A-Z]{1,3})\$?(\d+)$/i.exec(address);
  if (!match?.[1] || !match[2]) {
    return undefined;
  }
  return { column: columnNumber(match[1]), row: Number(match[2]) };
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

function displayTextLength(value: string): number {
  let units = 0;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    const wide = code >= 0x1100 && (
      code <= 0x115f
      || code === 0x2329
      || code === 0x232a
      || (code >= 0x2e80 && code <= 0xa4cf)
      || (code >= 0xac00 && code <= 0xd7a3)
      || (code >= 0xf900 && code <= 0xfaff)
      || (code >= 0xfe10 && code <= 0xfe6f)
      || (code >= 0xff00 && code <= 0xff60)
      || (code >= 0xffe0 && code <= 0xffe6)
    );
    units += wide ? 1 : 0.55;
  }
  return units;
}

function recommendedColumnWidth(value: string): number {
  const units = [...value].reduce((total, char) => {
    const code = char.codePointAt(0) ?? 0;
    const wide = code >= 0x1100 && code <= 0x11ff
      || code >= 0x2e80 && code <= 0xa4cf
      || code >= 0xac00 && code <= 0xd7a3
      || code >= 0xf900 && code <= 0xfaff
      || code >= 0xff00 && code <= 0xffef;
    return total + (wide ? 2.05 : 1.02);
  }, 0);
  const rounded = Math.ceil((units + 2 - 1e-9) * 10) / 10;
  return Math.min(255, rounded);
}

function cellEvidence(cell: InternalCell): Record<string, EvidenceValue> {
  return {
    address: cell.address,
    row: cell.row,
    column: cell.column,
    columnLetter: columnLetters(cell.column),
    value: cell.value,
    formula: cell.formula,
    hasFormula: cell.formula.length > 0,
    columnWidth: cell.columnWidth,
    characterEstimate: displayTextLength(cell.value),
    valueType: cell.valueType
  };
}

function mergeRange(ref: string): { top: number; left: number; bottom: number; right: number } | undefined {
  const [start, end] = ref.toUpperCase().split(":");
  if (!start || !end) {
    return undefined;
  }
  const first = addressParts(start);
  const last = addressParts(end);
  if (!first || !last) {
    return undefined;
  }
  return {
    top: Math.min(first.row, last.row),
    left: Math.min(first.column, last.column),
    bottom: Math.max(first.row, last.row),
    right: Math.max(first.column, last.column)
  };
}

function aggregateReferenceAddresses(cells: InternalCell[]): Set<string> {
  const output = new Set<string>();
  // Only numeric text can be reported, so ranges are matched against those cells alone.
  const candidates = cells.filter((cell) => TEXT_VALUE_TYPES.includes(cell.valueType) && NUMERIC_TEXT.test(cell.value.trim()));
  if (candidates.length === 0) return output;
  for (const cell of cells) {
    for (const aggregate of cell.formula.matchAll(/\b(?:SUM|AVERAGE|MIN|MAX|COUNT)\s*\(([^)]*)\)/gi)) {
      const argumentsText = aggregate[1] ?? "";
      for (const rangeMatch of argumentsText.matchAll(/\$?([A-Z]{1,3})\$?(\d+):\$?([A-Z]{1,3})\$?(\d+)/gi)) {
        const range = mergeRange(`${rangeMatch[1]}${rangeMatch[2]}:${rangeMatch[3]}${rangeMatch[4]}`);
        if (!range) continue;
        for (const candidate of candidates) {
          if (candidate.row >= range.top && candidate.row <= range.bottom
            && candidate.column >= range.left && candidate.column <= range.right) {
            output.add(candidate.address);
          }
        }
      }
      const singleReferences = argumentsText.replace(
        /\$?([A-Z]{1,3})\$?(\d+):\$?([A-Z]{1,3})\$?(\d+)/gi,
        ""
      );
      for (const reference of singleReferences.matchAll(/\$?([A-Z]{1,3})\$?(\d+)/gi)) {
        output.add(`${reference[1]}${reference[2]}`.toUpperCase());
      }
    }
  }
  return output;
}

/** Returns the width the first column needs, or undefined when the text is fully visible. */
function clippingDetector(cells: InternalCell[], layout: SheetLayout): (cell: InternalCell) => number | undefined {
  const occupied = new Set(cells.filter((cell) => cell.value || cell.formula).map((cell) => cell.address));
  const merges = layout.mergeRanges.map(mergeRange).filter((range) => range !== undefined);
  const mergesByRow = new Map<number, typeof merges>();
  const mergeAt = (row: number, column: number) => {
    let inRow = mergesByRow.get(row);
    if (!inRow) {
      inRow = merges.filter((range) => row >= range.top && row <= range.bottom);
      mergesByRow.set(row, inRow);
    }
    return inRow.find((range) => column >= range.left && column <= range.right);
  };
  const columnAt = (column: number) => layout.columns.find((range) => range.min <= column && column <= range.max);
  const widthOf = (column: number): number => {
    const range = columnAt(column);
    return range?.hidden ? 0 : range?.width ?? layout.defaultColumnWidth;
  };
  const hasRoom = (cell: InternalCell, step: 1 | -1, needed: number): boolean => {
    let spare = 0;
    for (let column = cell.column + step; column >= 1 && column <= MAX_COLUMN; column += step) {
      if (occupied.has(`${columnLetters(column)}${cell.row}`) || mergeAt(cell.row, column)) return false;
      spare += widthOf(column);
      if (spare >= needed) return true;
    }
    return false;
  };

  return (cell) => {
    // Numbers are reformatted by Excel, so their stored digits say nothing about the displayed width.
    if (cell.formula || !cell.value || !TEXT_VALUE_TYPES.includes(cell.valueType)) return undefined;
    if (cell.alignment?.wrap || cell.alignment?.shrink || columnAt(cell.column)?.hidden) return undefined;
    const merge = mergeAt(cell.row, cell.column);
    if (merge && (merge.top !== cell.row || merge.left !== cell.column)) return undefined;
    let width = cell.columnWidth;
    for (let column = cell.column + 1; column <= (merge?.right ?? cell.column); column += 1) width += widthOf(column);
    const excess = displayTextLength(cell.value) - Math.max(1, width - 1);
    if (excess <= 0) return undefined;
    const horizontal = cell.alignment?.horizontal ?? "";
    if (!merge && horizontal !== "fill") {
      const steps: Array<1 | -1> = horizontal === "right" ? [-1] : horizontal.startsWith("center") ? [-1, 1] : [1];
      if (steps.every((step) => hasRoom(cell, step, excess / steps.length))) return undefined;
    }
    const recommended = recommendedColumnWidth(cell.value);
    return merge ? Math.min(255, Math.round((cell.columnWidth + recommended - width) * 10) / 10) : recommended;
  };
}

function analyzeCells(
  sheetIndex: number,
  sheetName: string,
  knownSheets: Set<string>,
  cells: InternalCell[],
  layout: SheetLayout
): XrayAnomaly[] {
  const mergeRanges = layout.mergeRanges;
  const anomalies: XrayAnomaly[] = [];
  let sequence = 0;
  const add = (
    code: string,
    severity: "error" | "warning",
    targetIds: string[],
    message: string,
    evidence: Record<string, EvidenceValue>
  ): XrayAnomaly => {
    const anomaly: XrayAnomaly = {
      id: `${sheetIndex}-${code.toLowerCase()}-${++sequence}`,
      code,
      severity,
      unitIndex: sheetIndex,
      targetIds,
      message,
      evidence
    };
    anomalies.push(anomaly);
    return anomaly;
  };
  const byAddress = new Map(cells.map((cell) => [cell.address, cell]));
  const aggregateTargets = aggregateReferenceAddresses(cells);
  const clippedWidth = clippingDetector(cells, layout);
  const knownSheetNames = new Set([...knownSheets].map((name) => name.toLowerCase()));
  const references = new Map(cells.map((cell) => [cell.address, parseFormulaReferences(cell.formula)]));

  for (const cell of cells) {
    for (const errorCode of FORMULA_ERROR_CODES) {
      if (cell.value.includes(errorCode) || cell.formula.includes(errorCode)) {
        add(
          "FORMULA_ERROR",
          "error",
          [cell.id],
          `${sheetName}!${cell.address} contains ${errorCode}.`,
          { ...cellEvidence(cell), errorCode }
        );
      }
    }
    const referencedSheets = new Set((references.get(cell.address) ?? [])
      .filter((reference) => !reference.external)
      .flatMap((reference) => reference.sheets));
    for (const referencedSheet of referencedSheets) {
      if (!knownSheetNames.has(referencedSheet.toLowerCase())) {
        add(
          "INVALID_REFERENCE",
          "error",
          [cell.id],
          `${sheetName}!${cell.address} references missing sheet ${referencedSheet}.`,
          { ...cellEvidence(cell), referencedSheet }
        );
      }
    }
    const recommendedWidth = clippedWidth(cell);
    const numericString = aggregateTargets.has(cell.address)
      && TEXT_VALUE_TYPES.includes(cell.valueType)
      && NUMERIC_TEXT.test(cell.value.trim());
    if (numericString) {
      add(
        "NUMERIC_AS_STRING",
        "warning",
        [cell.id],
        `${sheetName}!${cell.address} stores a numeric value as text.`,
        { ...cellEvidence(cell), parsedNumber: Number(cell.value), repairEligibility: "regenerate_source" }
      );
    }
    if (recommendedWidth !== undefined) {
      const anomaly = add(
        "CELL_TEXT_CLIPPING_ESTIMATED",
        "warning",
        [cell.id],
        `${sheetName}!${cell.address} may clip in its configured column width.`,
        {
          ...cellEvidence(cell),
          recommendedColumnWidth: recommendedWidth,
          repairEligibility: "deterministic_patch"
        }
      );
      anomaly.remediation = {
        strategy: "widen_column_without_shrinking",
        targetField: "columnWidth",
        exampleSnippet: `Math.max(currentWidth, ${recommendedWidth})`
      };
    }
  }

  const columns = new Map<number, InternalCell[]>();
  for (const cell of cells) {
    const members = columns.get(cell.column) ?? [];
    members.push(cell);
    columns.set(cell.column, members);
  }
  for (const columnCells of columns.values()) {
    const formulas = columnCells.filter((cell) => cell.formula);
    if (formulas.length < 2) continue;
    const patternCounts = new Map<string, InternalCell[]>();
    for (const cell of formulas) {
      const pattern = normalizeFormulaToR1C1(cell.formula, cell.column, cell.row);
      const members = patternCounts.get(pattern) ?? [];
      members.push(cell);
      patternCounts.set(pattern, members);
    }
    const dominant = [...patternCounts.entries()].sort((left, right) => right[1].length - left[1].length)[0];
    if (!dominant || dominant[1].length < 2) continue;
    const [pattern, members] = dominant;
    const minimumRow = members.reduce((row, cell) => Math.min(row, cell.row), Number.POSITIVE_INFINITY);
    const maximumRow = members.reduce((row, cell) => Math.max(row, cell.row), 0);
    for (const cell of columnCells) {
      if (cell.formula || cell.row < minimumRow || cell.row > maximumRow + 1) continue;
      if (!cell.value || !/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(cell.value.trim())) continue;
      add(
        "FORMULA_PATTERN_INCONSISTENCY",
        "warning",
        [...members.slice(0, 5).map((item) => item.id), cell.id],
        `${sheetName}!${cell.address} breaks the dominant ${pattern} formula pattern in this column.`,
        {
          ...cellEvidence(cell),
          dominantPattern: pattern,
          formulaExampleCount: members.length,
          repairEligibility: "regenerate_source"
        }
      );
    }
  }

  for (const reference of mergeRanges) {
    const range = mergeRange(reference);
    if (!range) {
      continue;
    }
    for (const cell of cells) {
      if (cell.row >= range.top && cell.row <= range.bottom
        && cell.column >= range.left && cell.column <= range.right) {
        if (cell.row === range.top && cell.column === range.left) {
          continue;
        }
        if (cell.value || cell.formula) {
          add(
            "MERGED_CELL_COLLISION",
            "error",
            [cell.id],
            `${sheetName}!${cell.address} contains content inside merged range ${reference}.`,
            { ...cellEvidence(cell), mergeRange: reference }
          );
        }
      }
    }
  }

  const graph = new Map<string, string[]>();
  for (const cell of cells) {
    const dependencies = (references.get(cell.address) ?? [])
      .filter((reference) => !reference.external
        && (reference.sheets.length === 0
          || (reference.sheets.length === 1 && reference.sheets[0]!.toLowerCase() === sheetName.toLowerCase())))
      .flatMap((reference) => reference.points)
      .filter((point) => point.column !== undefined && point.row !== undefined)
      .map((point) => `${columnLetters(point.column!)}${point.row}`)
      .filter((address) => byAddress.has(address));
    graph.set(cell.address, dependencies);
  }
  const visited = new Set<string>();
  const activeIndex = new Map<string, number>();
  const reportedCycles = new Set<string>();
  const reportCycle = (cycle: string[]): void => {
    const key = [...cycle].sort().join("|");
    if (reportedCycles.has(key)) return;
    reportedCycles.add(key);
    const cycleCells = cycle.map((item) => byAddress.get(item)).filter((item): item is InternalCell => Boolean(item));
    add(
      "CIRCULAR_REFERENCE",
      "error",
      cycleCells.map((cell) => cell.id),
      `${sheetName} contains a circular reference across ${cycle.join(" -> ")}.`,
      { addresses: cycle, formulas: cycleCells.map((cell) => cell.formula) }
    );
  };
  // Iterative: a filled-down running total chains thousands of cells.
  for (const root of graph.keys()) {
    if (visited.has(root)) continue;
    const stack = [{ address: root, next: 0 }];
    activeIndex.set(root, 0);
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]!;
      const dependency = graph.get(frame.address)?.[frame.next];
      if (dependency === undefined) {
        stack.pop();
        activeIndex.delete(frame.address);
        visited.add(frame.address);
        continue;
      }
      frame.next += 1;
      const cycleStart = activeIndex.get(dependency);
      if (cycleStart !== undefined) {
        reportCycle(stack.slice(cycleStart).map((item) => item.address));
      } else if (!visited.has(dependency)) {
        activeIndex.set(dependency, stack.length);
        stack.push({ address: dependency, next: 0 });
      }
    }
  }

  return anomalies;
}

function publicUnit(index: number, name: string, hidden: boolean, sourcePath: string, cells: InternalCell[]): ArtifactUnit {
  return {
    index,
    name,
    hidden,
    sourcePath,
    shapes: cells.map(({ address: _address, row: _row, column: _column, columnWidth: _width, formula: _formula, value: _value, valueType: _valueType, alignment: _alignment, ...cell }) => cell as ArtifactShape)
  };
}

async function scanXlsx(targetPath: string, options: SheetScanOptions): Promise<ScanResult> {
  const resolvedPath = path.resolve(targetPath);
  const bytes = await readFile(resolvedPath);
  const targetHash = createHash("sha256").update(bytes).digest("hex");
  const native = await scanXlsxNative(bytes, options.nativeWasmPath);
  const sheetNames = new Set(native.units.map((unit) => unit.name));
  const units: ArtifactUnit[] = [];
  const anomalies: XrayAnomaly[] = [];

  for (const nativeUnit of native.units) {
    if (nativeUnit.hidden && options.includeHidden === false) {
      continue;
    }
    const unitIndex = units.length + 1;
    const cells: InternalCell[] = nativeUnit.shapes.map((shape) => ({
      id: shape.id,
      name: shape.name,
      kind: shape.metrics.hasFormula || shape.metrics.valueType === "str" ? "other" : "text",
      unitIndex,
      box: { x: 0, y: 0, w: 0, h: 0 },
      text: shape.text,
      metrics: {
        address: shape.metrics.address,
        row: shape.metrics.row,
        column: shape.metrics.column,
        valueType: shape.metrics.valueType,
        hasFormula: shape.metrics.hasFormula
      },
      address: shape.metrics.address,
      row: shape.metrics.row,
      column: shape.metrics.column,
      columnWidth: shape.columnWidth,
      formula: shape.formula,
      value: shape.text,
      valueType: shape.metrics.valueType,
      alignment: shape.alignment
    }));
    units.push(publicUnit(unitIndex, nativeUnit.name, nativeUnit.hidden, nativeUnit.sourcePath, cells));
    anomalies.push(...analyzeCells(unitIndex, nativeUnit.name, sheetNames, cells, {
      mergeRanges: nativeUnit.mergeRanges,
      columns: nativeUnit.columns ?? [],
      defaultColumnWidth: nativeUnit.defaultColumnWidth ?? DEFAULT_COLUMN_WIDTH
    }));
  }

  return buildResult(resolvedPath, targetHash, "openxml-xlsx", units, anomalies);
}

function detectDelimiter(sample: string): string {
  const candidates = [",", ";", "\t", "|"];
  const counts = new Map(candidates.map((candidate) => [candidate, 0]));
  for (const line of sample.split(/\r?\n/).filter(Boolean).slice(0, 5)) {
    for (const candidate of candidates) {
      const count = [...line].filter((char) => char === candidate).length;
      counts.set(candidate, (counts.get(candidate) ?? 0) + count);
    }
  }
  return [...counts.entries()].sort((left, right) => right[1] - left[1])[0]?.[0] ?? ",";
}

function parseCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? "";
    const next = text[index + 1] ?? "";
    if (quoted) {
      if (char === '"' && next === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"' && field.length === 0) {
      quoted = true;
    } else if (char === delimiter) {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.replace(/\r$/, ""));
    rows.push(row);
  }
  return rows;
}

async function scanCsv(targetPath: string, options: SheetScanOptions): Promise<ScanResult> {
  const resolvedPath = path.resolve(targetPath);
  const bytes = await readFile(resolvedPath);
  const targetHash = createHash("sha256").update(bytes).digest("hex");
  const content = decodeCsv(bytes).replace(/^\uFEFF/, "");
  const delimiter = options.csvDelimiter ?? detectDelimiter(content);
  const rows = parseCsv(content, delimiter);
  const cells: InternalCell[] = [];
  const defaultWidth = options.defaultColumnWidth ?? DEFAULT_COLUMN_WIDTH;
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    for (let columnIndex = 0; columnIndex < (rows[rowIndex]?.length ?? 0); columnIndex += 1) {
      const value = rows[rowIndex]?.[columnIndex] ?? "";
      if (value.length === 0 && !value) {
        continue;
      }
      const address = `${columnLetters(columnIndex + 1)}${rowIndex + 1}`;
      cells.push({
        id: `csv-c${address}`,
        name: address,
        kind: value.startsWith("=") ? "other" : "text",
        unitIndex: 1,
        box: { x: 0, y: 0, w: 0, h: 0 },
        text: value,
        metrics: { address, row: rowIndex + 1, column: columnIndex + 1, hasFormula: value.startsWith("=") },
        address,
        row: rowIndex + 1,
        column: columnIndex + 1,
        columnWidth: defaultWidth,
        formula: value.startsWith("=") ? value.slice(1) : "",
        value,
        valueType: value.startsWith("=") ? "formula" : "str"
      });
    }
  }
  const anomalies = analyzeCells(1, "CSV", new Set(["CSV"]), cells, { mergeRanges: [], columns: [], defaultColumnWidth: defaultWidth });
  const unit = publicUnit(1, "CSV", false, path.basename(resolvedPath), cells);
  return buildResult(resolvedPath, targetHash, "csv", [unit], anomalies);
}

function buildResult(
  targetPath: string,
  targetHash: string,
  provider: string,
  units: ArtifactUnit[],
  anomalies: XrayAnomaly[]
): ScanResult {
  const errorCount = anomalies.filter((anomaly) => anomaly.severity === "error").length;
  const warningCount = anomalies.filter((anomaly) => anomaly.severity === "warning").length;
  const infoCount = anomalies.filter((anomaly) => anomaly.severity === "info").length;
  const result: ScanResult = {
    schemaVersion: "1.0.0",
    scanId: `sheetx-${randomUUID()}`,
    domain: "sheet-xray",
    provider,
    targetPath,
    targetHash,
    scannedAt: new Date().toISOString(),
    summary: { targetCount: units.length, errorCount, warningCount, infoCount },
    units,
    anomalies
  };
  return result;
}

export async function scanSheet(targetPath: string, options: SheetScanOptions = {}): Promise<ScanResult> {
  const extension = path.extname(targetPath).toLowerCase();
  if (extension === ".xlsx") {
    return scanXlsx(targetPath, options);
  }
  if (extension === ".csv") {
    return scanCsv(targetPath, options);
  }
  throw new Error(`Unsupported spreadsheet format: ${extension || "(none)"}.`);
}
