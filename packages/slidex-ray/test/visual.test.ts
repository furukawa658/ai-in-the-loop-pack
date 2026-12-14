import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { deflateSync } from "node:zlib";
import { analyzeRenderedSlides } from "../src/visual.js";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const typeBytes = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])));
  return Buffer.concat([length, typeBytes, data, checksum]);
}

async function png(pathValue: string, pixels: Array<[number, number, number, number]>): Promise<void> {
  const width = 10;
  const height = 10;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rawRows: Buffer[] = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      let remaining = index;
      const selected = pixels.find(([count]) => {
        remaining -= count;
        return remaining < 0;
      }) ?? pixels[pixels.length - 1]!;
      const offset = 1 + x * 3;
      row[offset] = selected[1];
      row[offset + 1] = selected[2];
      row[offset + 2] = selected[3];
    }
    rawRows.push(row);
  }
  await writeFile(pathValue, Buffer.concat([
    PNG_SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(rawRows))),
    chunk("IEND", Buffer.alloc(0))
  ]));
}

test("analyzes rendered PNGs for palette, contrast, and color distinction risks", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-visual-"));
  try {
    const balanced = path.join(temporary, "balanced.png");
    const lowContrast = path.join(temporary, "low-contrast.png");
    const colorRisk = path.join(temporary, "color-risk.png");
    await png(balanced, [[70, 248, 250, 252], [20, 31, 41, 55], [10, 190, 18, 60]]);
    await png(lowContrast, [[90, 119, 119, 119], [10, 136, 136, 136]]);
    await png(colorRisk, [[50, 208, 0, 0], [50, 0, 160, 0]]);

    const result = await analyzeRenderedSlides([balanced, lowContrast, colorRisk]);
    assert.equal(result.images.length, 3);
    assert.equal(result.images[0]!.findings.length, 0);
    assert.ok(result.images[1]!.findings.some((finding) => finding.code === "COLOR_DISTRIBUTION_IMBALANCE"));
    assert.ok(result.images[1]!.findings.some((finding) => finding.code === "LOW_PALETTE_CONTRAST"));
    assert.ok(result.images[2]!.findings.some((finding) => finding.code === "COLOR_DISTINCTION_RISK"));
    assert.ok(result.provider.includes("local"));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("rejects invalid PNG input without hiding the source path", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "slidex-visual-invalid-"));
  try {
    const invalid = path.join(temporary, "invalid.png");
    await writeFile(invalid, "not a png");
    await assert.rejects(analyzeRenderedSlides([invalid]), /invalid\.png/);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
