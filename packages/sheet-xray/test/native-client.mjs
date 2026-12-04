import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export class SheetXrayNative {
  static async load() {
    const wasmPath = path.join(packageRoot, "rust-core", "target", "wasm32-unknown-unknown", "release", "sheet_xray_native.wasm");
    const bytes = await readFile(wasmPath);
    const { instance } = await WebAssembly.instantiate(bytes, {});
    return new SheetXrayNative(instance.exports, wasmPath);
  }

  constructor(exports, wasmPath) {
    this.exports = exports;
    this.wasmPath = wasmPath;
  }

  scanXlsx(bytes) {
    const pointer = this.exports.sheet_xray_alloc(bytes.byteLength);
    new Uint8Array(this.exports.memory.buffer, pointer, bytes.byteLength).set(bytes);
    let outputPointer = 0;
    let outputLength = 0;
    try {
      const packed = this.exports.sheet_xray_scan_xlsx(pointer, bytes.byteLength);
      outputPointer = Number(packed >> 32n);
      outputLength = Number(packed & 0xffff_ffffn);
      const output = new TextDecoder().decode(new Uint8Array(this.exports.memory.buffer, outputPointer, outputLength));
      return JSON.parse(output);
    } finally {
      this.exports.sheet_xray_free(pointer, bytes.byteLength);
      if (outputPointer !== 0) this.exports.sheet_xray_free(outputPointer, outputLength);
    }
  }
}
