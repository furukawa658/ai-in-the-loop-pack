import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { renderMermaid, DIAGRAM_NODE_LIMIT, type SheetDiagram } from "./diagram.js";
import { decodeCsv } from "./encoding.js";
import { parseFormulaReferences } from "./formula.js";
import { scanXlsxNative, type NativeScanUnit } from "./native.js";

export type SheetTraceDirection = "precedents" | "dependents" | "both";

export interface SheetTraceOptions {
  sheet: string;
  address: string;
  direction?: SheetTraceDirection;
  includeHidden?: boolean;
  maxDepth?: number;
  maxNodes?: number;
  includeDiagram?: boolean;
  nativeWasmPath?: string;
}

export interface SheetTraceNode {
  key: string;
  sheet: string;
  address: string;
  depth: number;
  cellId?: string;
  hidden: boolean;
  exists: boolean;
  hasFormula: boolean;
  formula?: string;
  value?: string;
}

export interface SheetTraceEdge {
  from: string;
  to: string;
  reference: string;
}

export interface SheetUnresolvedReference {
  origin: string;
  sheet?: string;
  address?: string;
  reference: string;
  reason: "missing_sheet" | "external_workbook" | "excluded_hidden_sheet" | "unsupported_reference" | "range_too_large";
}

export interface SheetTraceResult {
  schemaVersion: "1.0.0";
  domain: "sheet-xray-trace";
  targetPath: string;
  targetHash: string;
  start: string;
  direction: SheetTraceDirection;
  maxDepth: number;
  maxNodes: number;
  truncated: boolean;
  nodeCount: number;
  edgeCount: number;
  nodes: SheetTraceNode[];
  edges: SheetTraceEdge[];
  cycles: string[][];
  unresolvedReferences: SheetUnresolvedReference[];
  omittedUnresolvedReferenceCount: number;
  diagram?: SheetDiagram;
}

export interface CellBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface SheetPrintArea extends CellBounds {
  sheet: string;
}

export interface TraceCell {
  key: string;
  sheet: string;
  address: string;
  cellId?: string;
  hidden: boolean;
  formula: string;
  value: string;
}

interface ParsedReference extends CellBounds {
  sheet?: string;
  reference: string;
}

interface OpenRange extends CellBounds {
  from: string;
  sheet: string;
  reference: string;
}

export interface Graph {
  cells: Map<string, TraceCell>;
  forward: Map<string, SheetTraceEdge[]>;
  reverse: Map<string, SheetTraceEdge[]>;
  unresolvedByOrigin: Map<string, SheetUnresolvedReference[]>;
  /** Whole-column, whole-row, and oversized ranges by sheet, matched by position instead of per-cell edges. */
  openRanges: Map<string, OpenRange[]>;
  idPrefixes: Map<string, string>;
}

export interface WorkbookGraph {
  targetPath: string;
  targetHash: string;
  units: NativeScanUnit[];
  visibleNames: Set<string>;
  graph: Graph;
  printAreas: SheetPrintArea[];
}

export const MAX_COLUMN = 16_384;
export const MAX_ROW = 1_048_576;
export const UNRESOLVED_LIMIT = 200;
const MAX_RANGE_CELLS = 10_000;
const CELL_PATTERN = /^\$?([A-Z]{1,3})\$?([1-9]\d{0,6})$/i;

export function columnNumber(letters: string): number {
  let value = 0;
  for (const character of letters.toUpperCase()) {
    value = value * 26 + character.charCodeAt(0) - 64;
  }
  return value;
}

export function columnLetters(index: number): string {
  let result = "";
  let value = index;
  while (value > 0) {
    value -= 1;
    result = String.fromCharCode(65 + value % 26) + result;
    value = Math.floor(value / 26);
  }
  return result;
}

function normalizeAddress(address: string): string | undefined {
  const match = CELL_PATTERN.exec(address);
  if (!match?.[1] || !match[2]) return undefined;
  const column = columnNumber(match[1]);
  const row = Number(match[2]);
  if (column < 1 || column > MAX_COLUMN || row < 1 || row > MAX_ROW) return undefined;
  return `${columnLetters(column)}${row}`;
}

export function key(sheet: string, address: string): string {
  return `${sheet}!${address}`;
}

/** Splits a node key at its last "!" because sheet names may contain "!". */
export function splitKey(nodeKey: string): { sheet: string; address: string; column?: number; row?: number } {
  const index = nodeKey.lastIndexOf("!");
  const sheet = nodeKey.slice(0, index);
  const address = nodeKey.slice(index + 1);
  const match = CELL_PATTERN.exec(address);
  return match?.[1] && match[2]
    ? { sheet, address, column: columnNumber(match[1]), row: Number(match[2]) }
    : { sheet, address };
}

export function boundsLabel(bounds: CellBounds): string {
  if (bounds.top === 1 && bounds.bottom === MAX_ROW) return `${columnLetters(bounds.left)}:${columnLetters(bounds.right)}`;
  if (bounds.left === 1 && bounds.right === MAX_COLUMN) return `${bounds.top}:${bounds.bottom}`;
  const start = `${columnLetters(bounds.left)}${bounds.top}`;
  const end = `${columnLetters(bounds.right)}${bounds.bottom}`;
  return start === end ? start : `${start}:${end}`;
}

export function stableId(graph: Graph, nodeKey: string): string {
  const cellId = graph.cells.get(nodeKey)?.cellId;
  if (cellId) return cellId;
  const { sheet, address } = splitKey(nodeKey);
  return `${graph.idPrefixes.get(sheet) ?? ""}${address}`;
}

function parseStart(sheet: string, address: string): { sheet: string; address: string } {
  const qualified = /^(?:'((?:[^']|'')+)'|(.+))!\s*(\$?[A-Z]{1,3}\$?[1-9]\d{0,6})$/i.exec(address);
  const resolvedSheet = qualified?.[1]?.replace(/''/g, "'") ?? qualified?.[2]?.trim() ?? sheet.trim();
  const resolvedAddress = normalizeAddress(qualified?.[3] ?? address);
  if (!resolvedSheet || !resolvedAddress) {
    throw new Error("trace requires a valid sheet and A1 address.");
  }
  return { sheet: resolvedSheet, address: resolvedAddress };
}

function parseLimit(value: number | undefined, fallback: number, minimum: number, maximum: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value)) throw new Error(`${name} must be a finite number.`);
  return Math.max(minimum, Math.min(maximum, Math.floor(value)));
}

function decodeXml(value: string): string {
  return value.replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

/** Blanks string literals and quoted sheet names so their text is not read as a name or function. */
export function withoutQuoted(formula: string): string {
  return formula.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'/g, (match) => match[0] === '"' ? '""' : "''");
}

function workbookNames(xml: string): Map<string, string> {
  const names = new Map<string, string>();
  for (const match of xml.matchAll(/<definedName\b[^>]*\bname="([^"]+)"[^>]*>([^<]+)<\/definedName>/g)) {
    const name = decodeXml(match[1] ?? "");
    if (!name.startsWith("_xlnm.")) names.set(name, decodeXml(match[2] ?? "").trim());
  }
  return names;
}

function parseReferences(formula: string): ParsedReference[] {
  return parseFormulaReferences(formula).flatMap((reference) => {
    if (reference.external) return [];
    const [first, second = first] = reference.points;
    if (!first || !second) return [];
    // A missing axis means a whole-column (B:B) or whole-row (3:3) reference.
    const bounds: CellBounds = {
      left: Math.min(first.column ?? 1, second.column ?? 1),
      right: Math.max(first.column ?? MAX_COLUMN, second.column ?? MAX_COLUMN),
      top: Math.min(first.row ?? 1, second.row ?? 1),
      bottom: Math.max(first.row ?? MAX_ROW, second.row ?? MAX_ROW)
    };
    const sheets = reference.sheets.length > 0 ? reference.sheets : [undefined];
    return sheets.map((sheet) => ({ sheet, ...bounds, reference: reference.text }));
  });
}

function expandRange(bounds: CellBounds): string[] | undefined {
  if ((bounds.right - bounds.left + 1) * (bounds.bottom - bounds.top + 1) > MAX_RANGE_CELLS) return undefined;
  const addresses: string[] = [];
  for (let row = bounds.top; row <= bounds.bottom; row += 1) {
    for (let column = bounds.left; column <= bounds.right; column += 1) {
      addresses.push(`${columnLetters(column)}${row}`);
    }
  }
  return addresses;
}

function externalReferences(formula: string, origin: string): SheetUnresolvedReference[] {
  return parseFormulaReferences(formula)
    .filter((reference) => reference.external)
    .map((reference) => ({ origin, reference: reference.text, reason: "external_workbook" as const }));
}

function addEdge(graph: Graph, source: TraceCell, targetKey: string, reference: string): void {
  const edge: SheetTraceEdge = { from: source.key, to: targetKey, reference };
  const forward = graph.forward.get(source.key) ?? [];
  if (!forward.some((item) => item.to === targetKey)) forward.push(edge);
  graph.forward.set(source.key, forward);
  const reverse = graph.reverse.get(targetKey) ?? [];
  if (!reverse.some((item) => item.from === source.key)) reverse.push(edge);
  graph.reverse.set(targetKey, reverse);
}

function pushUnresolved(graph: Graph, origin: string, item: SheetUnresolvedReference): void {
  const values = graph.unresolvedByOrigin.get(origin) ?? [];
  if (!values.some((value) => value.reason === item.reason && value.reference === item.reference && value.sheet === item.sheet)) {
    values.push(item);
  }
  graph.unresolvedByOrigin.set(origin, values);
}

function parseNamedReferences(formula: string, names: Map<string, string>): string[] {
  const output: string[] = [];
  const text = withoutQuoted(formula);
  for (const name of names.keys()) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`(?<![A-Za-z0-9_.!])${escaped}(?![A-Za-z0-9_.!])`, "i");
    if (pattern.test(text)) output.push(name);
  }
  return output;
}

function expandNamedReferences(
  formula: string,
  names: Map<string, string>,
  rootName?: string,
  active = new Set<string>()
): { references: Array<{ parsed: ParsedReference; namedBy: string }>; unresolved: string[] } {
  const references: Array<{ parsed: ParsedReference; namedBy: string }> = [];
  const unresolved: string[] = [];
  for (const name of parseNamedReferences(formula, names)) {
    if (active.has(name)) {
      unresolved.push([...active, name].join(" -> "));
      continue;
    }
    const nextActive = new Set(active);
    nextActive.add(name);
    const definition = names.get(name) ?? "";
    const expandedBy = rootName ?? name;
    for (const parsed of parseReferences(definition)) references.push({ parsed, namedBy: expandedBy });
    const nested = expandNamedReferences(definition, names, expandedBy, nextActive);
    references.push(...nested.references);
    unresolved.push(...nested.unresolved.map((value) => `${name} -> ${value}`));
  }
  return { references, unresolved };
}

function buildGraph(
  units: NativeScanUnit[],
  visibleNames: Set<string>,
  names: Map<string, string>
): Graph {
  const graph: Graph = {
    cells: new Map(),
    forward: new Map(),
    reverse: new Map(),
    unresolvedByOrigin: new Map(),
    openRanges: new Map(),
    idPrefixes: new Map()
  };
  for (const unit of units) {
    const sample = unit.shapes[0];
    graph.idPrefixes.set(unit.name, sample && sample.id.endsWith(sample.metrics.address)
      ? sample.id.slice(0, sample.id.length - sample.metrics.address.length)
      : `s${unit.index}-c`);
    if (!visibleNames.has(unit.name)) continue;
    for (const shape of unit.shapes) {
      const address = normalizeAddress(shape.metrics.address);
      if (!address) continue;
      const cell: TraceCell = {
        key: key(unit.name, address),
        sheet: unit.name,
        address,
        cellId: shape.id,
        hidden: unit.hidden,
        formula: shape.formula,
        value: shape.text
      };
      graph.cells.set(cell.key, cell);
    }
  }
  const unitNames = new Map(units.map((unit) => [unit.name.toLowerCase(), unit.name]));
  const allHiddenNames = new Set(units.filter((unit) => unit.hidden).map((unit) => unit.name));
  for (const cell of graph.cells.values()) {
    if (!cell.formula) continue;
    for (const external of externalReferences(cell.formula, cell.key)) pushUnresolved(graph, cell.key, external);
    const named = expandNamedReferences(cell.formula, names);
    for (const cycle of named.unresolved) {
      pushUnresolved(graph, cell.key, {
        origin: cell.key,
        reference: cycle,
        reason: "unsupported_reference"
      });
    }
    const resolvedTokens: Array<{ parsed: ParsedReference; namedBy?: string }> = [
      ...parseReferences(cell.formula).map((parsed) => ({ parsed })),
      ...named.references
    ];
    for (const token of resolvedTokens) {
      const requested = token.parsed.sheet ?? cell.sheet;
      const sheet = unitNames.get(requested.toLowerCase()) ?? requested;
      if (!unitNames.has(requested.toLowerCase())) {
        pushUnresolved(graph, cell.key, {
          origin: cell.key,
          sheet,
          address: boundsLabel(token.parsed),
          reference: token.namedBy ?? token.parsed.reference,
          reason: "missing_sheet"
        });
        continue;
      }
      if (!visibleNames.has(sheet) && allHiddenNames.has(sheet)) {
        pushUnresolved(graph, cell.key, {
          origin: cell.key,
          sheet,
          address: boundsLabel(token.parsed),
          reference: token.namedBy ?? token.parsed.reference,
          reason: "excluded_hidden_sheet"
        });
        continue;
      }
      const addresses = expandRange(token.parsed);
      if (!addresses) {
        const { left, top, right, bottom } = token.parsed;
        const ranges = graph.openRanges.get(sheet) ?? [];
        ranges.push({ from: cell.key, sheet, left, top, right, bottom, reference: token.namedBy ?? token.parsed.reference });
        graph.openRanges.set(sheet, ranges);
        pushUnresolved(graph, cell.key, {
          origin: cell.key,
          sheet,
          address: boundsLabel(token.parsed),
          reference: token.namedBy ?? token.parsed.reference,
          reason: "range_too_large"
        });
        continue;
      }
      for (const address of addresses) addEdge(graph, cell, key(sheet, address), token.namedBy ?? token.parsed.reference);
    }
  }
  return graph;
}

function parseCsvRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index] ?? "";
    const next = text[index + 1] ?? "";
    if (quoted && character === '"' && next === '"') {
      field += '"';
      index += 1;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (!quoted && character === delimiter) {
      row.push(field);
      field = "";
    } else if (!quoted && character === "\n") {
      row.push(field.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += character;
    }
  }
  if (field || row.length) rows.push([...row, field.replace(/\r$/, "")]);
  return rows;
}

function detectDelimiter(text: string): string {
  const sample = text.split(/\r?\n/).filter(Boolean).slice(0, 5).join("\n");
  return [",", ";", "\t", "|"]
    .map((candidate) => ({ candidate, count: [...sample].filter((character) => character === candidate).length }))
    .sort((left, right) => right.count - left.count)[0]?.candidate ?? ",";
}

function csvUnits(bytes: Uint8Array): NativeScanUnit[] {
  const text = decodeCsv(bytes).replace(/^\uFEFF/, "");
  const shapes = parseCsvRows(text, detectDelimiter(text)).flatMap((row, rowIndex) =>
    row.flatMap((value, columnIndex) => {
      if (!value) return [];
      const address = `${columnLetters(columnIndex + 1)}${rowIndex + 1}`;
      const hasFormula = value.startsWith("=");
      return [{
        id: `csv-c${address}`,
        name: address,
        text: value,
        formula: hasFormula ? value.slice(1) : "",
        columnWidth: 8.43,
        metrics: {
          address,
          row: rowIndex + 1,
          column: columnIndex + 1,
          valueType: hasFormula ? "formula" : "str",
          hasFormula
        }
      }];
    }));
  return [{ index: 1, name: "CSV", hidden: false, sourcePath: "input.csv", mergeRanges: [], shapes }];
}

function findCycles(nodes: Set<string>, edges: SheetTraceEdge[]): string[][] {
  const forward = new Map<string, SheetTraceEdge[]>();
  for (const edge of edges) {
    const list = forward.get(edge.from);
    if (list) list.push(edge);
    else forward.set(edge.from, [edge]);
  }
  const output: string[][] = [];
  const seenCycles = new Set<string>();
  const visited = new Set<string>();
  const activeIndex = new Map<string, number>();
  for (const root of nodes) {
    if (visited.has(root)) continue;
    const stack = [{ node: root, next: 0 }];
    activeIndex.set(root, 0);
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]!;
      const edge = forward.get(frame.node)?.[frame.next];
      if (!edge) {
        stack.pop();
        activeIndex.delete(frame.node);
        visited.add(frame.node);
        continue;
      }
      frame.next += 1;
      if (!nodes.has(edge.to)) continue;
      const cycleStart = activeIndex.get(edge.to);
      if (cycleStart !== undefined) {
        const cycle = [...stack.slice(cycleStart).map((item) => item.node), edge.to];
        const signature = [...new Set(cycle.slice(0, -1))].sort().join("|");
        if (!seenCycles.has(signature)) {
          seenCycles.add(signature);
          output.push(cycle);
        }
      } else if (!visited.has(edge.to)) {
        activeIndex.set(edge.to, stack.length);
        stack.push({ node: edge.to, next: 0 });
      }
    }
  }
  return output;
}

/** Formula cells that read `nodeKey`, through per-cell edges or position-matched open ranges. */
export function dependentEdges(graph: Graph, nodeKey: string): SheetTraceEdge[] {
  const direct = graph.reverse.get(nodeKey) ?? [];
  const { sheet, column, row } = splitKey(nodeKey);
  const ranges = graph.openRanges.get(sheet);
  if (!ranges || column === undefined || row === undefined) return direct;
  const sources = new Set(direct.map((edge) => edge.from));
  const output = [...direct];
  for (const range of ranges) {
    if (column < range.left || column > range.right || row < range.top || row > range.bottom) continue;
    if (sources.has(range.from)) continue;
    sources.add(range.from);
    output.push({ from: range.from, to: nodeKey, reference: range.reference });
  }
  return output;
}

export function workbookPrintAreas(workbookXml: string): SheetPrintArea[] {
  const sheetNames = [...workbookXml.matchAll(/<sheet\b[^>]*\bname="([^"]*)"/g)].map((match) => decodeXml(match[1] ?? ""));
  const output: SheetPrintArea[] = [];
  for (const match of workbookXml.matchAll(/<definedName\b([^>]*)>([^<]+)<\/definedName>/g)) {
    const attributes = match[1] ?? "";
    if (!/\bname="_xlnm\.Print_Area"/.test(attributes)) continue;
    const localSheet = sheetNames[Number(/\blocalSheetId="(\d+)"/.exec(attributes)?.[1] ?? Number.NaN)];
    const definition = decodeXml(match[2] ?? "");
    // A print area built by a formula such as OFFSET cannot be resolved without evaluating it.
    const remainder = parseFormulaReferences(definition).reduce((text, reference) => text.replace(reference.text, ""), definition);
    if (/[^,\s]/.test(remainder)) continue;
    for (const parsed of parseReferences(definition)) {
      const sheet = parsed.sheet ?? localSheet;
      if (!sheet) continue;
      const { left, top, right, bottom } = parsed;
      output.push({ sheet: sheetNames.find((name) => name.toLowerCase() === sheet.toLowerCase()) ?? sheet, left, top, right, bottom });
    }
  }
  return output;
}

export async function loadWorkbookGraph(
  targetPath: string,
  options: { includeHidden?: boolean; nativeWasmPath?: string }
): Promise<WorkbookGraph> {
  const resolvedPath = path.resolve(targetPath);
  const bytes = await readFile(resolvedPath);
  const targetHash = createHash("sha256").update(bytes).digest("hex");
  const extension = path.extname(resolvedPath).toLowerCase();
  let units: NativeScanUnit[];
  let names = new Map<string, string>();
  let printAreas: SheetPrintArea[] = [];
  if (extension === ".xlsx") {
    const entries = unzipSync(bytes);
    const workbook = entries["xl/workbook.xml"] ? strFromU8(entries["xl/workbook.xml"]!) : "";
    names = workbookNames(workbook);
    printAreas = workbookPrintAreas(workbook);
    units = (await scanXlsxNative(bytes, options.nativeWasmPath)).units;
  } else if (extension === ".csv") {
    units = csvUnits(bytes);
  } else {
    throw new Error(`Unsupported spreadsheet format: ${extension || "(none)"}.`);
  }
  const visibleUnits = options.includeHidden === false ? units.filter((unit) => !unit.hidden) : units;
  const visibleNames = new Set(visibleUnits.map((unit) => unit.name));
  return {
    targetPath: resolvedPath,
    targetHash,
    units,
    visibleNames,
    graph: buildGraph(units, visibleNames, names),
    printAreas: printAreas.filter((area) => visibleNames.has(area.sheet))
  };
}

export async function traceSheet(targetPath: string, options: SheetTraceOptions): Promise<SheetTraceResult> {
  const { targetPath: resolvedPath, targetHash, visibleNames, graph } = await loadWorkbookGraph(targetPath, options);
  const start = parseStart(options.sheet, options.address);
  if (!visibleNames.has(start.sheet)) throw new Error(`Worksheet is missing or excluded: ${start.sheet}`);
  const direction = options.direction ?? "both";
  const maxDepth = parseLimit(options.maxDepth, 5, 0, 100, "maxDepth");
  const maxNodes = parseLimit(options.maxNodes, 1_000, 1, 10_000, "maxNodes");
  const startKey = key(start.sheet, start.address);
  const depths = new Map<string, number>([[startKey, 0]]);
  const queue = [startKey];
  let truncated = false;
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const current = queue[cursor]!;
    const depth = depths.get(current) ?? 0;
    if (depth >= maxDepth) continue;
    const neighbors = new Set<string>();
    if (direction === "precedents" || direction === "both") {
      for (const edge of graph.forward.get(current) ?? []) neighbors.add(edge.to);
    }
    if (direction === "dependents" || direction === "both") {
      for (const edge of dependentEdges(graph, current)) neighbors.add(edge.from);
    }
    for (const neighbor of neighbors) {
      if (depths.has(neighbor)) continue;
      if (depths.size >= maxNodes) {
        truncated = true;
        continue;
      }
      depths.set(neighbor, depth + 1);
      queue.push(neighbor);
    }
  }
  const selected = new Set(depths.keys());
  const nodes = [...selected].map((nodeKey) => {
    const cell = graph.cells.get(nodeKey);
    const { sheet: sheetName, address: addressValue } = splitKey(nodeKey);
    return {
      key: nodeKey,
      sheet: cell?.sheet ?? sheetName,
      address: cell?.address ?? addressValue,
      depth: depths.get(nodeKey) ?? 0,
      cellId: stableId(graph, nodeKey),
      hidden: cell?.hidden ?? false,
      exists: Boolean(cell),
      hasFormula: Boolean(cell?.formula),
      formula: cell?.formula || undefined,
      value: cell?.value || undefined
    } satisfies SheetTraceNode;
  }).sort((left, right) => left.depth - right.depth || left.key.localeCompare(right.key));
  const edges: SheetTraceEdge[] = [];
  const edgeKeys = new Set<string>();
  for (const target of selected) {
    for (const edge of dependentEdges(graph, target)) {
      if (!selected.has(edge.from)) continue;
      const edgeKey = `${edge.from}\u0000${edge.to}`;
      if (edgeKeys.has(edgeKey)) continue;
      edgeKeys.add(edgeKey);
      edges.push(edge);
    }
  }
  const unresolvedReferences = [...selected].flatMap((node) => graph.unresolvedByOrigin.get(node) ?? []);
  const diagramKeys = new Set(nodes.slice(0, DIAGRAM_NODE_LIMIT).map((node) => node.key));
  const diagram: SheetDiagram | undefined = options.includeDiagram ? {
    format: "mermaid",
    nodeCount: diagramKeys.size,
    truncated: nodes.length > diagramKeys.size,
    source: renderMermaid(
      nodes.filter((node) => diagramKeys.has(node.key)).map((node) => ({
        id: stableId(graph, node.key),
        label: node.key,
        group: node.sheet,
        highlighted: node.key === startKey
      })),
      edges.filter((edge) => diagramKeys.has(edge.from) && diagramKeys.has(edge.to))
        .map((edge) => ({ from: stableId(graph, edge.to), to: stableId(graph, edge.from) }))
    )
  } : undefined;
  return {
    schemaVersion: "1.0.0",
    domain: "sheet-xray-trace",
    targetPath: resolvedPath,
    targetHash,
    start: startKey,
    direction,
    maxDepth,
    maxNodes,
    truncated,
    nodeCount: nodes.length,
    edgeCount: edges.length,
    nodes,
    edges,
    cycles: findCycles(selected, edges),
    unresolvedReferences: unresolvedReferences.slice(0, UNRESOLVED_LIMIT),
    omittedUnresolvedReferenceCount: Math.max(0, unresolvedReferences.length - UNRESOLVED_LIMIT),
    diagram
  };
}
