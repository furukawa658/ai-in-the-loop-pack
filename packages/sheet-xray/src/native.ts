import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { shiftFormula } from "./formula.js";

interface SheetXrayNativeExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  sheet_xray_alloc(length: number): number;
  sheet_xray_free(pointer: number, length: number): void;
  sheet_xray_scan_xlsx(pointer: number, length: number): bigint;
}

export interface NativeScanShape {
  id: string;
  name: string;
  text: string;
  formula: string;
  columnWidth: number;
  sharedIndex?: string;
  alignment?: { horizontal: string; wrap: boolean; shrink: boolean };
  metrics: {
    address: string;
    row: number;
    column: number;
    valueType: string;
    hasFormula: boolean;
  };
}

export interface NativeScanUnit {
  index: number;
  name: string;
  hidden: boolean;
  sourcePath: string;
  mergeRanges: string[];
  columns?: Array<{ min: number; max: number; width: number; hidden: boolean }>;
  defaultColumnWidth?: number;
  shapes: NativeScanShape[];
}

export interface NativeScanOutput {
  provider: string;
  units: NativeScanUnit[];
}

const loaded = new Map<string, Promise<SheetXrayNativeExports>>();

async function firstExisting(paths: string[]): Promise<string> {
  for (const candidate of paths) {
    try {
      await access(candidate);
      return candidate;
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  throw new Error(`SHEET-X-RAY WASM core not found. Checked: ${paths.join(", ")}`);
}

async function wasmPath(explicitPath?: string): Promise<string> {
  const configured = explicitPath || process.env.SHEETXRAY_WASM_PATH;
  const roots = new Set<string>([process.cwd()]);
  const entryPath = process.argv[1];
  if (entryPath) {
    let current = path.dirname(path.resolve(entryPath));
    for (let depth = 0; depth < 5; depth += 1) {
      roots.add(current);
      current = path.dirname(current);
    }
  }
  const candidates = [configured ?? ""];
  for (const root of roots) {
    candidates.push(
      path.join(root, "dist", "native", "sheet-xray-native.wasm"),
      path.join(root, "rust-core", "target", "wasm32-unknown-unknown", "release", "sheet_xray_native.wasm"),
      path.join(root, "packages", "sheet-xray", "rust-core", "target", "wasm32-unknown-unknown", "release", "sheet_xray_native.wasm")
    );
  }
  return firstExisting([...new Set(candidates.filter(Boolean))]);
}

async function loadExports(explicitPath?: string): Promise<SheetXrayNativeExports> {
  const resolvedPath = await wasmPath(explicitPath);
  let pending = loaded.get(resolvedPath);
  if (!pending) {
    pending = (async () => {
      const bytes = await readFile(resolvedPath);
      const instantiated = await WebAssembly.instantiate(bytes, {});
      return instantiated.instance.exports as SheetXrayNativeExports;
    })();
    loaded.set(resolvedPath, pending);
  }
  return pending;
}

// Excel stores a shared formula once; the other cells carry only its index.
function expandSharedFormulas(units: NativeScanUnit[]): void {
  for (const unit of units) {
    const masters = new Map<string, NativeScanShape>();
    for (const shape of unit.shapes) {
      if (shape.sharedIndex !== undefined && shape.formula && !masters.has(shape.sharedIndex)) {
        masters.set(shape.sharedIndex, shape);
      }
    }
    for (const shape of unit.shapes) {
      if (shape.sharedIndex === undefined || shape.formula) continue;
      const master = masters.get(shape.sharedIndex);
      if (master) {
        shape.formula = shiftFormula(
          master.formula,
          shape.metrics.row - master.metrics.row,
          shape.metrics.column - master.metrics.column
        );
      }
    }
  }
}

export async function scanXlsxNative(bytes: Uint8Array, explicitPath?: string): Promise<NativeScanOutput> {
  const exports = await loadExports(explicitPath);
  const pointer = exports.sheet_xray_alloc(bytes.byteLength);
  new Uint8Array(exports.memory.buffer, pointer, bytes.byteLength).set(bytes);
  let outputPointer = 0;
  let outputLength = 0;
  try {
    const packed = exports.sheet_xray_scan_xlsx(pointer, bytes.byteLength);
    outputPointer = Number(packed >> 32n);
    outputLength = Number(packed & 0xffff_ffffn);
    const encoded = new Uint8Array(exports.memory.buffer, outputPointer, outputLength);
    const result = JSON.parse(new TextDecoder().decode(encoded)) as NativeScanOutput;
    if (result.provider.startsWith("error:")) throw new Error(result.provider.slice("error: ".length));
    expandSharedFormulas(result.units);
    return result;
  } finally {
    exports.sheet_xray_free(pointer, bytes.byteLength);
    if (outputPointer !== 0) exports.sheet_xray_free(outputPointer, outputLength);
  }
}
