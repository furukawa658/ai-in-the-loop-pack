import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { scanXlsxNative, type NativeScanUnit } from "./native.js";

export type SheetTraceDirection = "precedents" | "dependents" | "both";

export interface SheetTraceOptions {
  sheet: string;
  address: string;
  direction?: SheetTraceDirection;
  includeHidden?: boolean;
  maxDepth?: number;
  maxNodes?: number;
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
}

interface TraceCell {
  key: string;
  sheet: string;
  address: string;
  cellId?: string;
  hidden: boolean;
  formula: string;
  value: string;
}

interface ParsedReference {
  sheet?: string;
  start: string;
  end?: string;
  reference: string;
}

interface Graph {
  cells: Map<string, TraceCell>;
  forward: Map<string, SheetTraceEdge[]>;
  reverse: Map<string, SheetTraceEdge[]>;
  unresolvedByOrigin: Map<string, SheetUnresolvedReference[]>;
}

const MAX_RANGE_CELLS = 10_000;
const CELL_PATTERN = /^\$?([A-Z]{1,3})\$?([1-9]\d{0,6})$/i;

function columnNumber(letters: string): number {
  let value = 0;
  for (const character of letters.toUpperCase()) {
    value = value * 26 + character.charCodeAt(0) - 64;
  }
  return value;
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

function normalizeAddress(address: string): string | undefined {
  const match = CELL_PATTERN.exec(address);
  if (!match?.[1] || !match[2]) return undefined;
  const column = columnNumber(match[1]);
  const row = Number(match[2]);
  if (column < 1 || column > 16_384 || row < 1 || row > 1_048_576) return undefined;
  return `${columnLetters(column)}${row}`;
}

function key(sheet: string, address: string): string {
  return `${sheet}!${address}`;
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
  return value.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'");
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
  const references: ParsedReference[] = [];
  const cleaned = formula.replace(/\[[^\]]+\][^!+\-*/,()\s]+!/g, (reference) => " ".repeat(reference.length));
  const pattern = /(?:(?:'((?:[^']|'')+)'|([A-Za-z_][A-Za-z0-9_.]*))!)?\$?([A-Z]{1,3})\$?([1-9]\d{0,6})(?::\$?([A-Z]{1,3})\$?([1-9]\d{0,6}))?/gi;
  for (const match of cleaned.matchAll(pattern)) {
    const startOffset = match.index ?? 0;
    const prefix = cleaned[startOffset - 1] ?? "";
    if (prefix === "!" && !match[1] && !match[2]) continue;
    const before = cleaned.slice(Math.max(0, startOffset - 1), startOffset);
    const after = cleaned.slice(startOffset + match[0].length, startOffset + match[0].length + 1);
    if (/[A-Za-z0-9_.]/.test(before) || /[A-Za-z0-9_.]/.test(after)) continue;
    const sheet = match[1]?.replace(/''/g, "'") ?? match[2];
    const start = normalizeAddress(`${match[3]}${match[4]}`);
    const end = match[5] && match[6] ? normalizeAddress(`${match[5]}${match[6]}`) : undefined;
    if (!start) continue;
    references.push({ sheet, start, end, reference: match[0] });
  }
  return references;
}

function expandRange(start: string, end?: string): string[] | undefined {
  if (!end) return [start];
  const first = CELL_PATTERN.exec(start);
  const last = CELL_PATTERN.exec(end);
  if (!first?.[1] || !first[2] || !last?.[1] || !last[2]) return undefined;
  const left = columnNumber(first[1]);
  const top = Number(first[2]);
  const right = columnNumber(last[1]);
  const bottom = Number(last[2]);
  const width = Math.abs(right - left) + 1;
  const height = Math.abs(bottom - top) + 1;
  if (width * height > MAX_RANGE_CELLS) return undefined;
  const addresses: string[] = [];
  for (let row = Math.min(top, bottom); row <= Math.max(top, bottom); row += 1) {
    for (let column = Math.min(left, right); column <= Math.max(left, right); column += 1) {
      addresses.push(`${columnLetters(column)}${row}`);
    }
  }
  return addresses;
}

function externalReferences(formula: string, origin: string): SheetUnresolvedReference[] {
  return [...formula.matchAll(/\[[^\]]+\][^!+\-*/,()\s]+!\$?[A-Z]{1,3}\$?[1-9]\d*/gi)]
    .map((match) => ({ origin, reference: match[0], reason: "external_workbook" as const }));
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
  for (const name of names.keys()) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`(?<![A-Za-z0-9_.!])${escaped}(?![A-Za-z0-9_.!])`, "i");
    if (pattern.test(formula)) output.push(name);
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
    unresolvedByOrigin: new Map()
  };
  for (const unit of units) {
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
  const allUnitNames = new Set(units.map((unit) => unit.name));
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
      const sheet = token.parsed.sheet ?? cell.sheet;
      if (!allUnitNames.has(sheet)) {
        pushUnresolved(graph, cell.key, {
          origin: cell.key,
          sheet,
          address: token.parsed.start,
          reference: token.namedBy ?? token.parsed.reference,
          reason: "missing_sheet"
        });
        continue;
      }
      if (!visibleNames.has(sheet) && allHiddenNames.has(sheet)) {
        pushUnresolved(graph, cell.key, {
          origin: cell.key,
          sheet,
          address: token.parsed.start,
          reference: token.namedBy ?? token.parsed.reference,
          reason: "excluded_hidden_sheet"
        });
        continue;
      }
      const addresses = expandRange(token.parsed.start, token.parsed.end);
      if (!addresses) {
        pushUnresolved(graph, cell.key, {
          origin: cell.key,
          sheet,
          address: `${token.parsed.start}:${token.parsed.end}`,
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
  const text = strFromU8(bytes).replace(/^\uFEFF/, "");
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

function findCycles(nodes: Set<string>, graph: Graph): string[][] {
  const output: string[][] = [];
  const seenCycles = new Set<string>();
  const visited = new Set<string>();
  const active: string[] = [];
  const activeIndex = new Map<string, number>();
  const visit = (node: string): void => {
    if (visited.has(node)) return;
    activeIndex.set(node, active.length);
    active.push(node);
    for (const edge of graph.forward.get(node) ?? []) {
      if (!nodes.has(edge.to)) continue;
      const cycleStart = activeIndex.get(edge.to);
      if (cycleStart !== undefined) {
        const cycle = [...active.slice(cycleStart), edge.to];
        const signature = [...new Set(cycle.slice(0, -1))].sort().join("|");
        if (!seenCycles.has(signature)) {
          seenCycles.add(signature);
          output.push(cycle);
        }
      } else {
        visit(edge.to);
      }
    }
    active.pop();
    activeIndex.delete(node);
    visited.add(node);
  };
  for (const node of nodes) visit(node);
  return output;
}

export async function traceSheet(targetPath: string, options: SheetTraceOptions): Promise<SheetTraceResult> {
  const resolvedPath = path.resolve(targetPath);
  const bytes = await readFile(resolvedPath);
  const targetHash = createHash("sha256").update(bytes).digest("hex");
  const extension = path.extname(resolvedPath).toLowerCase();
  let units: NativeScanUnit[];
  let names = new Map<string, string>();
  if (extension === ".xlsx") {
    const entries = unzipSync(bytes);
    const workbook = entries["xl/workbook.xml"] ? strFromU8(entries["xl/workbook.xml"]!) : "";
    names = workbookNames(workbook);
    units = (await scanXlsxNative(bytes, options.nativeWasmPath)).units;
  } else if (extension === ".csv") {
    units = csvUnits(bytes);
  } else {
    throw new Error(`Unsupported spreadsheet format: ${extension || "(none)"}.`);
  }
  const visibleUnits = options.includeHidden === false ? units.filter((unit) => !unit.hidden) : units;
  const visibleNames = new Set(visibleUnits.map((unit) => unit.name));
  const start = parseStart(options.sheet, options.address);
  if (!visibleNames.has(start.sheet)) throw new Error(`Worksheet is missing or excluded: ${start.sheet}`);
  const direction = options.direction ?? "both";
  const maxDepth = parseLimit(options.maxDepth, 5, 0, 100, "maxDepth");
  const maxNodes = parseLimit(options.maxNodes, 1_000, 1, 10_000, "maxNodes");
  const graph = buildGraph(units, visibleNames, names);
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
      for (const edge of graph.reverse.get(current) ?? []) neighbors.add(edge.from);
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
    const identity = /^(.*)!([A-Z]+\d+)$/i.exec(nodeKey);
    const sheetName = identity?.[1] ?? "";
    const addressValue = identity?.[2] ?? "";
    return {
      key: nodeKey,
      sheet: cell?.sheet ?? sheetName,
      address: cell?.address ?? addressValue,
      depth: depths.get(nodeKey) ?? 0,
      cellId: cell?.cellId,
      hidden: cell?.hidden ?? false,
      exists: Boolean(cell),
      hasFormula: Boolean(cell?.formula),
      formula: cell?.formula || undefined,
      value: cell?.value || undefined
    } satisfies SheetTraceNode;
  }).sort((left, right) => left.depth - right.depth || left.key.localeCompare(right.key));
  const edges: SheetTraceEdge[] = [];
  const edgeKeys = new Set<string>();
  for (const source of selected) {
    for (const edge of graph.forward.get(source) ?? []) {
      if (!selected.has(edge.to)) continue;
      const edgeKey = `${edge.from}\u0000${edge.to}`;
      if (edgeKeys.has(edgeKey)) continue;
      edgeKeys.add(edgeKey);
      edges.push(edge);
    }
  }
  const unresolvedReferences = [...selected].flatMap((node) => graph.unresolvedByOrigin.get(node) ?? []);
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
    cycles: findCycles(selected, graph),
    unresolvedReferences
  };
}
