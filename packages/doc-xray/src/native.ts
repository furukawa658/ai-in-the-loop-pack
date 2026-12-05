import { access, readFile } from "node:fs/promises";
import path from "node:path";
import type { ArtifactUnit, XrayAnomaly } from "@ai-in-the-loop/xray-core";

interface DocxNativeExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  doc_xray_alloc(length: number): number;
  doc_xray_free(pointer: number, length: number): void;
  doc_xray_scan_docx(pointer: number, length: number, maxEntries: number, maxExpandedBytes: number, maxEntities: number): bigint;
}

export interface NativeDocxLimits {
  maxArchiveEntries: number;
  maxExpandedBytes: number;
  maxXmlEntities: number;
}

export interface NativeScanOutput {
  provider: string;
  units: ArtifactUnit[];
  anomalies: XrayAnomaly[];
}

const loaded = new Map<string, Promise<DocxNativeExports>>();

async function firstExisting(paths: string[]): Promise<string> {
  for (const candidate of paths) {
    try {
      await access(candidate);
      return candidate;
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  throw new Error(`DOC-X-RAY WASM core not found. Checked: ${paths.join(", ")}`);
}

async function wasmPath(explicitPath?: string): Promise<string> {
  const configured = explicitPath || process.env.DOCXRAY_WASM_PATH;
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
      path.join(root, "dist", "native", "doc-xray-native.wasm"),
      path.join(root, "rust-core", "target", "wasm32-unknown-unknown", "release", "doc_xray_native.wasm"),
      path.join(root, "packages", "doc-xray", "rust-core", "target", "wasm32-unknown-unknown", "release", "doc_xray_native.wasm")
    );
  }
  return firstExisting([...new Set(candidates.filter(Boolean))]);
}

async function loadExports(explicitPath?: string): Promise<DocxNativeExports> {
  const resolvedPath = await wasmPath(explicitPath);
  let pending = loaded.get(resolvedPath);
  if (!pending) {
    pending = (async () => {
      const instantiated = await WebAssembly.instantiate(await readFile(resolvedPath), {});
      return instantiated.instance.exports as DocxNativeExports;
    })();
    loaded.set(resolvedPath, pending);
  }
  return pending;
}

export async function scanDocxNative(bytes: Uint8Array, limits: NativeDocxLimits, explicitPath?: string): Promise<NativeScanOutput> {
  const exports = await loadExports(explicitPath);
  const pointer = exports.doc_xray_alloc(bytes.byteLength);
  new Uint8Array(exports.memory.buffer, pointer, bytes.byteLength).set(bytes);
  let outputPointer = 0;
  let outputLength = 0;
  try {
    const packed = exports.doc_xray_scan_docx(pointer, bytes.byteLength, limits.maxArchiveEntries, limits.maxExpandedBytes, limits.maxXmlEntities);
    outputPointer = Number(packed >> 32n);
    outputLength = Number(packed & 0xffff_ffffn);
    const encoded = new Uint8Array(exports.memory.buffer, outputPointer, outputLength);
    const result = JSON.parse(new TextDecoder().decode(encoded)) as NativeScanOutput;
    if (result.provider.startsWith("error:")) throw new Error(result.provider.slice("error: ".length));
    return result;
  } finally {
    exports.doc_xray_free(pointer, bytes.byteLength);
    if (outputPointer !== 0) exports.doc_xray_free(outputPointer, outputLength);
  }
}
