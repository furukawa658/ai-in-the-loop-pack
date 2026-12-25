import { DIAGRAM_NODE_LIMIT, renderMermaid, type DiagramEdge, type DiagramNode, type SheetDiagram } from "./diagram.js";
import {
  boundsLabel,
  columnNumber,
  dependentEdges,
  key,
  loadWorkbookGraph,
  MAX_COLUMN,
  MAX_ROW,
  splitKey,
  stableId,
  UNRESOLVED_LIMIT,
  withoutQuoted,
  type CellBounds,
  type SheetUnresolvedReference
} from "./tracer.js";

export interface SheetImpactOptions {
  sheet: string;
  /** A cell (B2), a range (B2:D9), or whole columns (B or B:D). */
  target: string;
  includeHidden?: boolean;
  maxDepth?: number;
  maxNodes?: number;
  /** How many downstream cells are listed individually; ranges always cover every traversed cell. */
  maxListedCells?: number;
  nativeWasmPath?: string;
}

export type SheetRecalculationReason =
  | "depends_on_changed_range"
  | "formula_in_changed_range"
  | "volatile_function"
  | "dynamic_reference";

export interface SheetImpactRangeGroup<Reason extends string> {
  sheet: string;
  reason: Reason;
  cellCount: number;
  ranges: string[];
  omittedRangeCount: number;
}

export interface SheetImpactNode {
  id: string;
  key: string;
  sheet: string;
  address: string;
  depth: number;
  hidden: boolean;
  formula: string;
  cachedValue?: string;
  volatile: boolean;
}

export interface SheetImpactPrintArea {
  sheet: string;
  range: string;
  containsTarget: boolean;
  affectedCellCount: number;
  affectedRanges: string[];
  omittedRangeCount: number;
}

export interface SheetImpactResult {
  schemaVersion: "1.0.0";
  domain: "sheet-xray-impact";
  targetPath: string;
  targetHash: string;
  target: { sheet: string; range: string; kind: "cell" | "range" | "column" };
  maxDepth: number;
  maxNodes: number;
  truncated: boolean;
  summary: {
    changedCellCount: number;
    referencedChangedCellCount: number;
    downstreamCellCount: number;
    recalculationRequiredCellCount: number;
    affectedSheets: Array<{ sheet: string; downstreamCellCount: number }>;
    affectedPrintAreaCount: number;
  };
  changedCells: Array<{ id: string; key: string; hasFormula: boolean }>;
  omittedChangedCellCount: number;
  downstream: SheetImpactNode[];
  omittedDownstreamCount: number;
  calculation: {
    evaluated: false;
    withoutCalculation: Array<SheetImpactRangeGroup<"direct_edit">>;
    requiresExcelRecalculation: Array<SheetImpactRangeGroup<SheetRecalculationReason>>;
  };
  printAreas: SheetImpactPrintArea[];
  sheetsWithoutPrintArea: string[];
  excludedHiddenSheets: string[];
  unresolvedReferences: SheetUnresolvedReference[];
  omittedUnresolvedReferenceCount: number;
  diagram: SheetDiagram;
  limits: string[];
}

const RANGE_LIMIT = 50;
const CHANGED_CELL_LIMIT = 200;
const FORMULA_LIMIT = 240;
// Excel stores newer functions with an "_xlfn." prefix, e.g. _xlfn.RANDARRAY.
const DYNAMIC_FUNCTIONS = /(?<![A-Za-z0-9_.])(?:_xlfn\.)?(?:INDIRECT|OFFSET)\s*\(/i;
const VOLATILE_FUNCTIONS = /(?<![A-Za-z0-9_.])(?:_xlfn\.)?(?:NOW|TODAY|RAND|RANDBETWEEN|RANDARRAY|CELL|INFO|INDIRECT|OFFSET)\s*\(/i;

function parseTarget(target: string): { bounds: CellBounds; kind: "cell" | "range" | "column" } {
  const text = target.replace(/\$/g, "").trim().toUpperCase();
  const cells = /^([A-Z]{1,3})([1-9]\d{0,6})(?::([A-Z]{1,3})([1-9]\d{0,6}))?$/.exec(text);
  const columns = /^([A-Z]{1,3})(?::([A-Z]{1,3}))?$/.exec(text);
  let bounds: CellBounds;
  if (cells) {
    const columnValues = [columnNumber(cells[1]!), columnNumber(cells[3] ?? cells[1]!)];
    const rowValues = [Number(cells[2]), Number(cells[4] ?? cells[2])];
    bounds = { left: Math.min(...columnValues), right: Math.max(...columnValues), top: Math.min(...rowValues), bottom: Math.max(...rowValues) };
  } else if (columns) {
    const columnValues = [columnNumber(columns[1]!), columnNumber(columns[2] ?? columns[1]!)];
    bounds = { left: Math.min(...columnValues), right: Math.max(...columnValues), top: 1, bottom: MAX_ROW };
  } else {
    throw new Error("impact requires a target cell (B2), range (B2:D9), or column (B or B:D) without a sheet prefix; whole rows are not supported.");
  }
  if (bounds.right > MAX_COLUMN || bounds.bottom > MAX_ROW) throw new Error(`impact target is outside the worksheet: ${target}`);
  return { bounds, kind: columns && !cells ? "column" : cells?.[3] ? "range" : "cell" };
}

function parseLimit(value: number | undefined, fallback: number, minimum: number, maximum: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value)) throw new Error(`${name} must be a finite number.`);
  return Math.max(minimum, Math.min(maximum, Math.floor(value)));
}

function contains(bounds: CellBounds, column: number, row: number): boolean {
  return column >= bounds.left && column <= bounds.right && row >= bounds.top && row <= bounds.bottom;
}

function intersects(left: CellBounds, right: CellBounds): boolean {
  return left.left <= right.right && right.left <= left.right && left.top <= right.bottom && right.top <= left.bottom;
}

/** Merges cells into vertical runs, then joins neighbouring columns that share the same rows. */
function compressRanges(addresses: string[]): string[] {
  const points = addresses.flatMap((address) => {
    const { column, row } = splitKey(`!${address}`);
    return column === undefined || row === undefined ? [] : [{ column, row }];
  }).sort((first, second) => first.column - second.column || first.row - second.row);
  const runs: CellBounds[] = [];
  for (const point of points) {
    const last = runs[runs.length - 1];
    if (last && last.left === point.column && last.bottom + 1 >= point.row) last.bottom = Math.max(last.bottom, point.row);
    else runs.push({ left: point.column, right: point.column, top: point.row, bottom: point.row });
  }
  runs.sort((first, second) => first.top - second.top || first.bottom - second.bottom || first.left - second.left);
  const merged: CellBounds[] = [];
  for (const run of runs) {
    const last = merged[merged.length - 1];
    if (last && last.top === run.top && last.bottom === run.bottom && last.right + 1 === run.left) last.right = run.right;
    else merged.push({ ...run });
  }
  return merged
    .sort((first, second) => first.left - second.left || first.top - second.top)
    .map(boundsLabel);
}

function limitedRanges(addresses: string[]): { ranges: string[]; omittedRangeCount: number } {
  const ranges = compressRanges(addresses);
  return { ranges: ranges.slice(0, RANGE_LIMIT), omittedRangeCount: Math.max(0, ranges.length - RANGE_LIMIT) };
}

export async function impactSheet(targetPath: string, options: SheetImpactOptions): Promise<SheetImpactResult> {
  const loaded = await loadWorkbookGraph(targetPath, options);
  const { graph } = loaded;
  const requestedSheet = options.sheet.trim().toLowerCase();
  const sheet = [...loaded.visibleNames].find((name) => name.toLowerCase() === requestedSheet);
  if (!sheet) throw new Error(`Worksheet is missing or excluded: ${options.sheet}`);
  const { bounds, kind } = parseTarget(options.target);
  const maxDepth = parseLimit(options.maxDepth, 100, 1, 100, "maxDepth");
  const maxNodes = parseLimit(options.maxNodes, 5_000, 1, 10_000, "maxNodes");
  const maxListedCells = parseLimit(options.maxListedCells, 100, 0, 1_000, "maxListedCells");
  const inTarget = (nodeKey: string): boolean => {
    const position = splitKey(nodeKey);
    return position.sheet === sheet && position.column !== undefined && position.row !== undefined
      && contains(bounds, position.column, position.row);
  };

  // Value flow edges: `from` is the changed or recalculated precedent, `to` is the formula that reads it.
  const flow: Array<{ from: string; to: string }> = [];
  const depths = new Map<string, number>();
  const queue: string[] = [];
  let truncated = false;
  const visit = (precedent: string, dependent: string, depth: number): void => {
    if (inTarget(dependent)) return;
    if (!depths.has(dependent)) {
      if (depths.size >= maxNodes) {
        truncated = true;
        return;
      }
      depths.set(dependent, depth);
      queue.push(dependent);
    }
    flow.push({ from: precedent, to: dependent });
  };
  for (const [precedent, edges] of graph.reverse) {
    if (!inTarget(precedent)) continue;
    for (const edge of edges) visit(precedent, edge.from, 1);
  }
  for (const range of graph.openRanges.get(sheet) ?? []) {
    if (!intersects(range, bounds)) continue;
    const overlap: CellBounds = {
      left: Math.max(range.left, bounds.left),
      right: Math.min(range.right, bounds.right),
      top: Math.max(range.top, bounds.top),
      bottom: Math.min(range.bottom, bounds.bottom)
    };
    visit(key(sheet, boundsLabel(overlap)), range.from, 1);
  }
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const current = queue[cursor]!;
    const depth = depths.get(current) ?? 0;
    for (const edge of dependentEdges(graph, current)) {
      if (depth >= maxDepth && !depths.has(edge.from)) {
        if (!inTarget(edge.from)) truncated = true;
        continue;
      }
      visit(current, edge.from, depth + 1);
    }
  }

  const downstream = [...depths.entries()].map(([nodeKey, depth]) => {
    const cell = graph.cells.get(nodeKey)!;
    return {
      id: stableId(graph, nodeKey),
      key: nodeKey,
      sheet: cell.sheet,
      address: cell.address,
      depth,
      hidden: cell.hidden,
      formula: cell.formula.length > FORMULA_LIMIT ? `${cell.formula.slice(0, FORMULA_LIMIT)}…` : cell.formula,
      cachedValue: cell.value || undefined,
      volatile: VOLATILE_FUNCTIONS.test(withoutQuoted(cell.formula))
    } satisfies SheetImpactNode;
  }).sort((first, second) => first.depth - second.depth || first.key.localeCompare(second.key));

  const existingChanged = [...graph.cells.values()].filter((cell) => inTarget(cell.key));
  const referenced = [...new Set(flow.map((edge) => edge.from).filter((nodeKey) => !depths.has(nodeKey)))].sort();

  const groups = new Map<string, { sheet: string; reason: string; addresses: string[] }>();
  const classify = (sheetName: string, reason: string, address: string): void => {
    const groupKey = `${sheetName}\u0000${reason}`;
    const group = groups.get(groupKey) ?? { sheet: sheetName, reason, addresses: [] };
    group.addresses.push(address);
    groups.set(groupKey, group);
  };
  for (const cell of existingChanged) classify(cell.sheet, cell.formula ? "formula_in_changed_range" : "direct_edit", cell.address);
  for (const node of downstream) classify(node.sheet, "depends_on_changed_range", node.address);
  for (const cell of graph.cells.values()) {
    if (!cell.formula || depths.has(cell.key) || inTarget(cell.key)) continue;
    const formula = withoutQuoted(cell.formula);
    if (DYNAMIC_FUNCTIONS.test(formula)) classify(cell.sheet, "dynamic_reference", cell.address);
    else if (VOLATILE_FUNCTIONS.test(formula)) classify(cell.sheet, "volatile_function", cell.address);
  }
  const rangeGroups = [...groups.values()].map((group) => ({
    sheet: group.sheet,
    reason: group.reason,
    cellCount: group.addresses.length,
    ...limitedRanges(group.addresses)
  }));
  const withoutCalculation = rangeGroups.filter((group) => group.reason === "direct_edit") as Array<SheetImpactRangeGroup<"direct_edit">>;
  const requiresExcelRecalculation = rangeGroups.filter((group) => group.reason !== "direct_edit") as Array<SheetImpactRangeGroup<SheetRecalculationReason>>;

  const affected = [
    ...existingChanged.map((cell) => ({ sheet: cell.sheet, address: cell.address })),
    ...downstream.map((node) => ({ sheet: node.sheet, address: node.address }))
  ];
  const printAreas = loaded.printAreas.map((area) => {
    const inside = affected.filter((cell) => {
      const position = splitKey(`!${cell.address}`);
      return cell.sheet === area.sheet && contains(area, position.column!, position.row!);
    }).map((cell) => cell.address);
    const { ranges, omittedRangeCount } = limitedRanges(inside);
    return {
      sheet: area.sheet,
      range: boundsLabel(area),
      containsTarget: area.sheet === sheet && intersects(area, bounds),
      affectedCellCount: inside.length,
      affectedRanges: ranges,
      omittedRangeCount
    } satisfies SheetImpactPrintArea;
  });
  const affectedSheetNames = [...new Set([sheet, ...downstream.map((node) => node.sheet)])];
  const sheetsWithPrintArea = new Set(loaded.printAreas.map((area) => area.sheet));
  const downstreamBySheet = new Map<string, number>();
  for (const node of downstream) downstreamBySheet.set(node.sheet, (downstreamBySheet.get(node.sheet) ?? 0) + 1);

  // Each downstream cell is followed by the changed cells it reads, so a wide target cannot use up the node budget alone.
  const changedSources = new Map<string, string[]>();
  for (const edge of flow) {
    if (depths.has(edge.from)) continue;
    const list = changedSources.get(edge.to);
    if (list) list.push(edge.from);
    else changedSources.set(edge.to, [edge.from]);
  }
  const shown = new Set<string>();
  for (const node of downstream) {
    if (shown.size >= DIAGRAM_NODE_LIMIT) break;
    shown.add(node.key);
    for (const source of changedSources.get(node.key) ?? []) {
      if (shown.size < DIAGRAM_NODE_LIMIT) shown.add(source);
    }
  }
  const diagramNodes: DiagramNode[] = [...shown].map((nodeKey) => ({
    id: stableId(graph, nodeKey),
    label: nodeKey,
    group: splitKey(nodeKey).sheet,
    highlighted: !depths.has(nodeKey)
  }));
  const diagramEdges: DiagramEdge[] = [];
  const seenEdges = new Set<string>();
  for (const edge of flow) {
    const edgeKey = `${edge.from}\u0000${edge.to}`;
    if (seenEdges.has(edgeKey) || !shown.has(edge.from) || !shown.has(edge.to)) continue;
    seenEdges.add(edgeKey);
    diagramEdges.push({ from: stableId(graph, edge.from), to: stableId(graph, edge.to) });
  }
  const unresolvedReferences = downstream.flatMap((node) => graph.unresolvedByOrigin.get(node.key) ?? [])
    .filter((reference) => reference.reason !== "range_too_large");

  return {
    schemaVersion: "1.0.0",
    domain: "sheet-xray-impact",
    targetPath: loaded.targetPath,
    targetHash: loaded.targetHash,
    target: { sheet, range: boundsLabel(bounds), kind },
    maxDepth,
    maxNodes,
    truncated,
    summary: {
      changedCellCount: existingChanged.length,
      referencedChangedCellCount: referenced.length,
      downstreamCellCount: downstream.length,
      recalculationRequiredCellCount: requiresExcelRecalculation.reduce((total, group) => total + group.cellCount, 0),
      affectedSheets: [...downstreamBySheet.entries()].map(([name, count]) => ({ sheet: name, downstreamCellCount: count })),
      affectedPrintAreaCount: printAreas.filter((area) => area.containsTarget || area.affectedCellCount > 0).length
    },
    changedCells: referenced.slice(0, CHANGED_CELL_LIMIT).map((nodeKey) => ({
      id: stableId(graph, nodeKey),
      key: nodeKey,
      hasFormula: Boolean(graph.cells.get(nodeKey)?.formula)
    })),
    omittedChangedCellCount: Math.max(0, referenced.length - CHANGED_CELL_LIMIT),
    downstream: downstream.slice(0, maxListedCells),
    omittedDownstreamCount: Math.max(0, downstream.length - maxListedCells),
    calculation: { evaluated: false, withoutCalculation, requiresExcelRecalculation },
    printAreas,
    sheetsWithoutPrintArea: affectedSheetNames.filter((name) => !sheetsWithPrintArea.has(name)),
    excludedHiddenSheets: loaded.units.filter((unit) => !loaded.visibleNames.has(unit.name)).map((unit) => unit.name),
    unresolvedReferences: unresolvedReferences.slice(0, UNRESOLVED_LIMIT),
    omittedUnresolvedReferenceCount: Math.max(0, unresolvedReferences.length - UNRESOLVED_LIMIT),
    diagram: {
      format: "mermaid",
      nodeCount: shown.size,
      truncated: shown.size < referenced.length + downstream.length,
      source: renderMermaid(diagramNodes, diagramEdges)
    },
    limits: [
      "The workbook is read, never written or recalculated. cachedValue is the value Excel last saved and is stale for every cell under requiresExcelRecalculation.",
      "withoutCalculation cells take the edited value as-is. Empty cells inside the target are also direct edits but are not listed.",
      "dynamic_reference formulas (INDIRECT, OFFSET) may read the target; this cannot be decided without evaluating them. Their dependents and those of volatile_function cells are listed only when they also reach the target through static references.",
      "External workbook links, data connections, macros, structured table references, defined names built from volatile or dynamic functions, charts, pivot tables, conditional formats, and data validations are not traced.",
      "A sheet in sheetsWithoutPrintArea has no fixed print area and prints its whole used range, unless its print area is defined by a formula, which is not resolved."
    ]
  };
}
