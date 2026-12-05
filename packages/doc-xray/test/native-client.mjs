import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export class DocxNative {
  static async load() {
    const wasmPath = path.join(packageRoot, "rust-core", "target", "wasm32-unknown-unknown", "release", "doc_xray_native.wasm");
    const { instance } = await WebAssembly.instantiate(await readFile(wasmPath), {});
    return new DocxNative(instance.exports, wasmPath);
  }
  constructor(exports, wasmPath) { this.exports = exports; this.wasmPath = wasmPath; }
  scanDocx(bytes) {
    const pointer = this.exports.doc_xray_alloc(bytes.byteLength);
    new Uint8Array(this.exports.memory.buffer, pointer, bytes.byteLength).set(bytes);
    let outputPointer = 0;
    let outputLength = 0;
    try {
      const packed = this.exports.doc_xray_scan_docx(pointer, bytes.byteLength, 2000, 50 * 1024 * 1024, 1000);
      outputPointer = Number(packed >> 32n);
      outputLength = Number(packed & 0xffff_ffffn);
      const encoded = new Uint8Array(this.exports.memory.buffer, outputPointer, outputLength);
      const result = JSON.parse(new TextDecoder().decode(encoded));
      if (String(result.provider).startsWith("error:")) throw new Error(result.provider.slice("error: ".length));
      return result;
    } finally {
      this.exports.doc_xray_free(pointer, bytes.byteLength);
      if (outputPointer !== 0) this.exports.doc_xray_free(outputPointer, outputLength);
    }
  }
}
