import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { XMLParser } from "fast-xml-parser";
import { strFromU8, unzipSync } from "fflate";
import type {
  ArtifactShape,
  ArtifactUnit,
  EvidenceValue,
  ScanResult,
  XrayAnomaly
} from "@ai-in-the-loop/xray-core";

interface XmlNode {
  [key: string]: unknown;
}

interface InternalCell extends ArtifactShape {
  address: string;
  row: number;
  column: number;
  columnWidth: number;
  formula: string;
  value: string;
}

interface ColumnWidth {
  min: number;
  max: number;
  width: number;
}

export interface SheetScanOptions {
  includeHidden?: boolean;
  csvDelimiter?: string;
  defaultColumnWidth?: number;
}

const DEFAULT_COLUMN_WIDTH = 8.43;
const FORMULA_ERROR_CODES = ["#REF!", "#NAME?", "#VALUE!", "#DIV/0!", "#N/A", "#NUM!", "#SPILL!", "#CALC!"];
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

function attributeString(node: XmlNode | undefined, key: string, fallback = ""): string {
  const value = node?.[`@_${key}`];
  return value === undefined || value === null ? fallback : String(value);
}

function attributeNumber(node: XmlNode | undefined, key: string, fallback = 0): number {
  const value = Number(node?.[`@_${key}`]);
  return Number.isFinite(value) ? value : fallback;
}

function nodeText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  const node = asNode(value);
  if (!node) {
    return "";
  }
  if (typeof node["#text"] === "string" || typeof node["#text"] === "number") {
    return String(node["#text"]);
  }
  return "";
}

function collectText(node: XmlNode | undefined): string {
  if (!node) {
    return "";
  }
  let result = "";
  for (const [key, value] of Object.entries(node)) {
    if (key === "t") {
      for (const textValue of asArray(value)) {
        result += nodeText(textValue);
      }
    } else if (key !== "@_rPr") {
      for (const nested of asArray(value)) {
        result += collectText(asNode(nested));
      }
    }
  }
  return result;
}

function parseXml(xml: string): XmlNode {
  return asNode(parser.parse(xml)) ?? {};
}

function zipText(files: Record<string, Uint8Array>, entryPath: string): string {
  const bytes = files[entryPath];
  if (!bytes) {
    throw new Error(`Invalid workbook: missing ${entryPath}`);
  }
  return strFromU8(bytes);
}

function resolveZipTarget(base: string, target: string): string {
  const normalized = target.replace(/^\/+/, "");
  return normalized.startsWith("xl/")
    ? path.posix.normalize(normalized)
    : path.posix.normalize(path.posix.join(base, normalized));
}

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
    characterEstimate: displayTextLength(cell.value)
  };
}

function formulaReferences(formula: string): Array<{ sheet?: string; address: string }> {
  const references: Array<{ sheet?: string; address: string }> = [];
  const pattern = /(?:(?:'((?:[^']|'')+)'|([A-Za-z_][A-Za-z0-9_.]*))!)?\$?([A-Z]{1,3})\$?(\d+)/g;
  for (const match of formula.matchAll(pattern)) {
    const sheet = match[1]?.replace(/''/g, "'") ?? match[2];
    references.push({ sheet, address: `${match[3]}${match[4]}`.toUpperCase() });
  }
  return references;
}

function formulaSheetNames(formula: string): string[] {
  return [...formula.matchAll(/(?:'((?:[^']|'')+)'|([A-Za-z_][A-Za-z0-9_.]*))!/g)]
    .map((match) => (match[1]?.replace(/''/g, "'") ?? match[2] ?? ""))
    .filter(Boolean);
}

function sharedStrings(files: Record<string, Uint8Array>): string[] {
  const entry = Object.keys(files).find((name) => name.toLowerCase() === "xl/sharedstrings.xml");
  if (!entry) {
    return [];
  }
  const root = child(parseXml(zipText(files, entry)), "sst");
  return asArray(root?.si).map((value) => collectText(asNode(value)));
}

function xlsxRelationships(workbookPath: string, files: Record<string, Uint8Array>): Map<string, string> {
  const relationshipsPath = `${path.posix.dirname(workbookPath)}/_rels/${path.posix.basename(workbookPath)}.rels`;
  const root = child(parseXml(zipText(files, relationshipsPath)), "Relationships");
  const result = new Map<string, string>();
  for (const value of asArray(root?.Relationship)) {
    const relationship = asNode(value);
    const id = attributeString(relationship, "Id");
    const target = attributeString(relationship, "Target");
    if (id && target) {
      result.set(id, resolveZipTarget(path.posix.dirname(workbookPath), target));
    }
  }
  return result;
}

function columnWidths(root: XmlNode | undefined, defaultWidth: number): ColumnWidth[] {
  const output: ColumnWidth[] = [];
  for (const value of asArray(child(root, "cols")?.col)) {
    const node = asNode(value);
    if (!node) {
      continue;
    }
    output.push({
      min: attributeNumber(node, "min", 1),
      max: attributeNumber(node, "max", 1),
      width: attributeNumber(node, "width", defaultWidth)
    });
  }
  return output;
}

function widthForColumn(column: number, widths: ColumnWidth[], defaultWidth: number): number {
  return widths.find((item) => item.min <= column && column <= item.max)?.width ?? defaultWidth;
}

function createInternalCell(
  sheetId: string,
  sheetIndex: number,
  cellNode: XmlNode,
  shared: string[],
  widths: ColumnWidth[],
  defaultWidth: number
): InternalCell | undefined {
  const address = attributeString(cellNode, "r").toUpperCase();
  const position = addressParts(address);
  if (!position) {
    return undefined;
  }
  const type = attributeString(cellNode, "t");
  const rawValue = nodeText(child(cellNode, "v")?.["#text"] ?? cellNode.v);
  let value = rawValue;
  if (type === "s") {
    const index = Number(rawValue);
    value = Number.isInteger(index) ? shared[index] ?? "" : "";
  } else if (type === "inlineStr") {
    value = collectText(child(cellNode, "is"));
  }
  const formula = nodeText(child(cellNode, "f")?.["#text"] ?? cellNode.f);
  const columnWidth = widthForColumn(position.column, widths, defaultWidth);
  const id = `${sheetId}-c${address}`;
  return {
    id,
    name: address,
    kind: formula || type === "str" ? "other" : "text",
    unitIndex: sheetIndex,
    box: { x: 0, y: 0, w: 0, h: 0 },
    text: value,
    metrics: {
      address,
      row: position.row,
      column: position.column,
      valueType: type || "n",
      hasFormula: Boolean(formula)
    },
    address,
    row: position.row,
    column: position.column,
    columnWidth,
    formula,
    value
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

function analyzeCells(
  sheetIndex: number,
  sheetName: string,
  knownSheets: Set<string>,
  cells: InternalCell[],
  mergeRanges: string[]
): XrayAnomaly[] {
  const anomalies: XrayAnomaly[] = [];
  let sequence = 0;
  const add = (
    code: string,
    severity: "error" | "warning",
    targetIds: string[],
    message: string,
    evidence: Record<string, EvidenceValue>
  ): void => {
    anomalies.push({
      id: `${sheetIndex}-${code.toLowerCase()}-${++sequence}`,
      code,
      severity,
      unitIndex: sheetIndex,
      targetIds,
      message,
      evidence
    });
  };
  const byAddress = new Map(cells.map((cell) => [cell.address, cell]));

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
    for (const referencedSheet of formulaSheetNames(cell.formula)) {
      if (!knownSheets.has(referencedSheet)) {
        add(
          "INVALID_REFERENCE",
          "error",
          [cell.id],
          `${sheetName}!${cell.address} references missing sheet ${referencedSheet}.`,
          { ...cellEvidence(cell), referencedSheet }
        );
      }
    }
    const clipping = !cell.formula
      && Boolean(cell.value)
      && displayTextLength(cell.value) > Math.max(1, cell.columnWidth - 1);
    if (clipping) {
      add(
        "CELL_TEXT_CLIPPING_ESTIMATED",
        "warning",
        [cell.id],
        `${sheetName}!${cell.address} may clip in its configured column width.`,
        cellEvidence(cell)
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
    const dependencies = formulaReferences(cell.formula)
      .filter((reference) => !reference.sheet || reference.sheet === sheetName)
      .map((reference) => reference.address)
      .filter((address) => byAddress.has(address));
    graph.set(cell.address, dependencies);
  }
  const visited = new Set<string>();
  const active: string[] = [];
  const activeIndex = new Map<string, number>();
  const reportedCycles = new Set<string>();
  const visit = (address: string): void => {
    if (visited.has(address)) {
      return;
    }
    activeIndex.set(address, active.length);
    active.push(address);
    for (const dependency of graph.get(address) ?? []) {
      const cycleStart = activeIndex.get(dependency);
      if (cycleStart !== undefined) {
        const cycle = active.slice(cycleStart);
        const key = [...cycle].sort().join("|");
        if (!reportedCycles.has(key)) {
          reportedCycles.add(key);
          const cycleCells = cycle.map((item) => byAddress.get(item)).filter((item): item is InternalCell => Boolean(item));
          add(
            "CIRCULAR_REFERENCE",
            "error",
            cycleCells.map((cell) => cell.id),
            `${sheetName} contains a circular reference across ${cycle.join(" -> ")}.`,
            { addresses: cycle, formulas: cycleCells.map((cell) => cell.formula) }
          );
        }
      } else {
        visit(dependency);
      }
    }
    active.pop();
    activeIndex.delete(address);
    visited.add(address);
  };
  for (const address of graph.keys()) {
    visit(address);
  }

  return anomalies;
}

function publicUnit(index: number, name: string, hidden: boolean, sourcePath: string, cells: InternalCell[]): ArtifactUnit {
  return {
    index,
    name,
    hidden,
    sourcePath,
    shapes: cells.map(({ address: _address, row: _row, column: _column, columnWidth: _width, formula: _formula, value: _value, ...cell }) => cell as ArtifactShape)
  };
}

async function scanXlsx(targetPath: string, options: SheetScanOptions): Promise<ScanResult> {
  const resolvedPath = path.resolve(targetPath);
  const bytes = await readFile(resolvedPath);
  const targetHash = createHash("sha256").update(bytes).digest("hex");
  const files = unzipSync(bytes) as Record<string, Uint8Array>;
  const workbookPath = Object.keys(files).find((name) => name.toLowerCase() === "xl/workbook.xml");
  if (!workbookPath) {
    throw new Error("Invalid XLSX: xl/workbook.xml is missing.");
  }
  const workbook = child(parseXml(zipText(files, workbookPath)), "workbook");
  const relationships = xlsxRelationships(workbookPath, files);
  const shared = sharedStrings(files);
  const sheetNodes = asArray(child(workbook, "sheets")?.sheet).map((value) => asNode(value)).filter((value): value is XmlNode => Boolean(value));
  const sheetNames = new Set(sheetNodes.map((sheet) => attributeString(sheet, "name")));
  const units: ArtifactUnit[] = [];
  const anomalies: XrayAnomaly[] = [];
  const defaultWidth = options.defaultColumnWidth ?? DEFAULT_COLUMN_WIDTH;

  for (const sheet of sheetNodes) {
    const name = attributeString(sheet, "name", `Sheet ${units.length + 1}`);
    const hidden = ["hidden", "veryHidden"].includes(attributeString(sheet, "state"));
    if (hidden && options.includeHidden === false) {
      continue;
    }
    const sheetId = `s${attributeString(sheet, "sheetId", String(units.length + 1))}`;
    const relationshipId = attributeString(sheet, "id") || attributeString(sheet, "r:id");
    const sourcePath = relationships.get(relationshipId);
    if (!sourcePath || !files[sourcePath]) {
      throw new Error(`Invalid XLSX: ${relationshipId || "missing relationship"} does not resolve to a worksheet.`);
    }
    const worksheet = child(parseXml(zipText(files, sourcePath)), "worksheet");
    const widths = columnWidths(worksheet, defaultWidth);
    const cells: InternalCell[] = [];
    for (const rowValue of asArray(child(worksheet, "sheetData")?.row)) {
      const row = asNode(rowValue);
      for (const cellValue of asArray(row?.c)) {
        const cell = asNode(cellValue);
        if (!cell) {
          continue;
        }
        const normalized = createInternalCell(sheetId, units.length + 1, cell, shared, widths, defaultWidth);
        if (normalized) {
          cells.push(normalized);
        }
      }
    }
    const mergeRanges = asArray(child(worksheet, "mergeCells")?.mergeCell)
      .map((value) => attributeString(asNode(value), "ref"))
      .filter(Boolean);
    units.push(publicUnit(units.length + 1, name, hidden, sourcePath, cells));
    anomalies.push(...analyzeCells(units.length, name, sheetNames, cells, mergeRanges));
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
  const content = strFromU8(bytes).replace(/^\uFEFF/, "");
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
        value
      });
    }
  }
  const anomalies = analyzeCells(1, "CSV", new Set(["CSV"]), cells, []);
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
