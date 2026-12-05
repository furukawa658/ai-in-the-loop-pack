import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export class SlidexNative {
  static async load() {
    const wasmPath = path.join(packageRoot, "rust-core", "target", "wasm32-unknown-unknown", "release", "slidex_ray_native.wasm");
    const { instance } = await WebAssembly.instantiate(await readFile(wasmPath), {});
    return new SlidexNative(instance.exports, wasmPath);
  }

  constructor(exports, wasmPath) {
    this.exports = exports;
    this.wasmPath = wasmPath;
  }

  scanPptx(bytes) {
    const pointer = this.exports.slidex_ray_alloc(bytes.byteLength);
    new Uint8Array(this.exports.memory.buffer, pointer, bytes.byteLength).set(bytes);
    let outputPointer = 0;
    let outputLength = 0;
    try {
      const packed = this.exports.slidex_ray_scan_pptx(pointer, bytes.byteLength, 0.05, 0.05, 0.06, 0.07);
      outputPointer = Number(packed >> 32n);
      outputLength = Number(packed & 0xffff_ffffn);
      const encoded = new Uint8Array(this.exports.memory.buffer, outputPointer, outputLength);
      const result = JSON.parse(new TextDecoder().decode(encoded));
      if (String(result.provider).startsWith("error:")) throw new Error(result.provider.slice("error: ".length));
      return result;
    } finally {
      this.exports.slidex_ray_free(pointer, bytes.byteLength);
      if (outputPointer !== 0) this.exports.slidex_ray_free(outputPointer, outputLength);
    }
  }
}
