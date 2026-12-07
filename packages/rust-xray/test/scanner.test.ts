import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { repairRust } from "../src/repair.js";
import { scanRust } from "../src/scanner.js";

const packageRoot = path.resolve(import.meta.dirname, "..", "..");

test("normalizes native Rust diagnostics", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "rust-xray-ts-"));
  try {
    const file = path.join(directory, "sample.rs");
    await writeFile(file, "pub fn load(path: &str) -> std::io::Result<String> { std::fs::read_to_string(path).unwrap() }\n", "utf8");
    const snapshot = await scanRust(file, {}, packageRoot);
    assert.equal(snapshot.scan.schemaVersion, "1.0.0");
    assert.equal(snapshot.scan.provider, "rust-xray");
    assert.equal(snapshot.scan.summary.errorCount, 1);
    const finding = snapshot.scan.anomalies[0];
    assert.ok(finding);
    assert.equal(finding.code, "RUST-001");
    assert.ok(finding.suggestedPatches?.length);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("heals only when the native scanner provides a guarded patch", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "rust-xray-heal-"));
  try {
    const file = path.join(directory, "sample.rs");
    await writeFile(file, "pub fn load(path: &str) -> std::io::Result<String> { std::fs::read_to_string(path).unwrap() }\n", "utf8");
    const result = await repairRust(file, {}, packageRoot);
    const repaired = await readFile(file, "utf8");
    assert.equal(result.modified, true);
    assert.match(repaired, /read_to_string\(path\)\?/);
    assert.equal(result.after.summary.errorCount, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
