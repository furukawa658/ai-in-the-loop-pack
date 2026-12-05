import { access, readFile } from "node:fs/promises";
import path from "node:path";
import type { ArtifactUnit, XrayAnomaly } from "@ai-in-the-loop/xray-core";

interface SlidexNativeExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  slidex_ray_alloc(length: number): number;
  slidex_ray_free(pointer: number, length: number): void;
  slidex_ray_scan_pptx(pointer: number, length: number, left: number, right: number, top: number, bottom: number): bigint;
}

export interface NativeScanOutput {
  provider: string;
  canvas: { width: number; height: number; aspectRatio: number };
  units: ArtifactUnit[];
  anomalies: XrayAnomaly[];
}

export interface NativeSafeMargin {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const loaded = new Map<string, Promise<SlidexNativeExports>>();

async function firstExisting(paths: string[]): Promise<string> {
  for (const candidate of paths) {
    try {
      await access(candidate);
      return candidate;
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  throw new Error(`SLIDEX-RAY WASM core not found. Checked: ${paths.join(", ")}`);
}

async function wasmPath(explicitPath?: string): Promise<string> {
  const configured = explicitPath || process.env.SLIDEXRAY_WASM_PATH;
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
      path.join(root, "dist", "native", "slidex-ray-native.wasm"),
      path.join(root, "rust-core", "target", "wasm32-unknown-unknown", "release", "slidex_ray_native.wasm"),
      path.join(root, "packages", "slidex-ray", "rust-core", "target", "wasm32-unknown-unknown", "release", "slidex_ray_native.wasm")
    );
  }
  return firstExisting([...new Set(candidates.filter(Boolean))]);
}

async function loadExports(explicitPath?: string): Promise<SlidexNativeExports> {
  const resolvedPath = await wasmPath(explicitPath);
  let pending = loaded.get(resolvedPath);
  if (!pending) {
    pending = (async () => {
      const instantiated = await WebAssembly.instantiate(await readFile(resolvedPath), {});
      return instantiated.instance.exports as SlidexNativeExports;
    })();
    loaded.set(resolvedPath, pending);
  }
  return pending;
}

export async function scanPptxNative(
  bytes: Uint8Array,
  margin: NativeSafeMargin,
  explicitPath?: string
): Promise<NativeScanOutput> {
  const exports = await loadExports(explicitPath);
  const pointer = exports.slidex_ray_alloc(bytes.byteLength);
  new Uint8Array(exports.memory.buffer, pointer, bytes.byteLength).set(bytes);
  let outputPointer = 0;
  let outputLength = 0;
  try {
    const packed = exports.slidex_ray_scan_pptx(
      pointer,
      bytes.byteLength,
      margin.left,
      margin.right,
      margin.top,
      margin.bottom
    );
    outputPointer = Number(packed >> 32n);
    outputLength = Number(packed & 0xffff_ffffn);
    const encoded = new Uint8Array(exports.memory.buffer, outputPointer, outputLength);
    const result = JSON.parse(new TextDecoder().decode(encoded)) as NativeScanOutput;
    if (result.provider.startsWith("error:")) throw new Error(result.provider.slice("error: ".length));
    return result;
  } finally {
    exports.slidex_ray_free(pointer, bytes.byteLength);
    if (outputPointer !== 0) exports.slidex_ray_free(outputPointer, outputLength);
  }
}
