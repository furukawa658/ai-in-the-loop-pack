import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { scanDocument, scanMarkdown } from "../src/scanner.js";
import { createEntityDocx, createFixtureDocx, createFixtureMarkdown, createLimitedZip } from "./fixture.js";

const hash = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

test("scans Markdown structure without modifying it", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "doc-xray-"));
  try {
    const targetPath = await createFixtureMarkdown(path.join(temporary, "fixture.md"));
    const before = await readFile(targetPath);
    const result = await scanMarkdown(targetPath);
    assert.equal(hash(await readFile(targetPath)), hash(before));
    assert.equal(result.targetHash, hash(before));
    assert.equal(result.units.length, 1);
    assert.ok(result.units[0]?.shapes.some((shape) => shape.id === "md-l1"));
    const codes = new Set(result.anomalies.map((anomaly) => anomaly.code));
    for (const code of ["HEADING_LEVEL_JUMP", "DUPLICATE_HEADING_ID", "BROKEN_INTERNAL_LINK", "MALFORMED_TABLE"]) {
      assert.ok(codes.has(code), code);
    }
    assert.equal(result.anomalies.some((anomaly) => anomaly.message.includes("Not a heading")), false);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("integrates Mermaid findings from Markdown with source locations", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "doc-xray-mermaid-"));
  try {
    const targetPath = path.join(temporary, "diagram.md");
    await writeFile(targetPath, [
      "# Architecture",
      "",
      "```js",
      "A[Input / source] ---> B[Save]",
      "```",
      "",
      "```mermaid",
      "flowchart LR",
      "A[Input / source] ---> B[Save]",
      "A[Duplicate]",
      "```"
    ].join("\n"), "utf8");

    const result = await scanMarkdown(targetPath);
    const mermaidFindings = result.anomalies.filter((item) => item.code.startsWith("DIAG-"));
    const arrow = mermaidFindings.find((item) => item.code === "DIAG-004" && item.severity === "error");
    const duplicate = mermaidFindings.find((item) => item.code === "DIAG-002");

    assert.ok(arrow);
    assert.equal(arrow.location?.line, 9);
    assert.equal(arrow.evidence.line, 9);
    assert.equal(arrow.evidence.fenceStartLine, 7);
    assert.equal(arrow.evidence.mermaidBlock, 1);
    assert.ok(typeof arrow.evidence.diagramTargetId === "string");
    assert.equal(arrow.evidence.diagramTargetId, arrow.targetIds[0]);
    assert.equal(typeof arrow.evidence.contentHash, "string");
    assert.equal(result.units[0]?.shapes.some((shape) => shape.id === arrow.evidence.diagramTargetId), true);
    assert.ok(duplicate);
    assert.equal(duplicate.location?.line, 10);
    assert.deepEqual(duplicate.evidence.definitionLines, [9, 10]);
    assert.equal(result.anomalies.filter((item) => item.code === "DIAG-001").length, 1);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("reports actionable Markdown structure defects", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "doc-xray-structure-"));
  try {
    const targetPath = path.join(temporary, "structure.md");
    await writeFile(targetPath, [
      "# Structure",
      "",
      "##",
      "",
      "```",
      "plain text",
      "```",
      "",
      "[Missing](./missing.md)"
    ].join("\n"), "utf8");

    const result = await scanMarkdown(targetPath);
    const codes = new Set(result.anomalies.map((item) => item.code));
    for (const code of ["EMPTY_HEADING", "CODE_FENCE_LANGUAGE_MISSING", "BROKEN_RELATIVE_LINK"]) {
      assert.ok(codes.has(code), code);
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("reports an unclosed Mermaid fence in Markdown at its source line", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "doc-xray-unclosed-mermaid-"));
  try {
    const targetPath = path.join(temporary, "unclosed.md");
    await writeFile(targetPath, "# Architecture\n\n```mermaid\nflowchart TD\nA --> B", "utf8");

    const result = await scanMarkdown(targetPath);
    const finding = result.anomalies.find((item) => item.code === "DIAG-007");

    assert.ok(finding);
    assert.equal(finding.location?.line, 3);
    assert.equal(finding.evidence.line, 3);
    assert.equal(finding.targetIds[0], finding.evidence.diagramTargetId);
    assert.equal(result.units[0]?.shapes.some((shape) => shape.id === finding.evidence.diagramTargetId), true);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("scans DOCX parts and detects broken relationships and numbering", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "doc-xray-"));
  try {
    const targetPath = await createFixtureDocx(path.join(temporary, "fixture.docx"));
    const before = await readFile(targetPath);
    const result = await scanDocument(targetPath);
    assert.equal(hash(await readFile(targetPath)), hash(before));
    assert.equal(result.provider, "openxml-docx");
    assert.ok(result.units[0]?.shapes.some((shape) => shape.id === "docx-p1"));
    assert.ok(result.units[0]?.shapes.some((shape) => shape.id === "docx-table1"));
    assert.ok(result.units[0]?.shapes.some((shape) => shape.id === "docx-header1"));
    assert.ok(result.units[0]?.shapes.some((shape) => shape.id === "docx-footer1"));
    const codes = new Set(result.anomalies.map((anomaly) => anomaly.code));
    assert.ok(codes.has("BROKEN_RELATIONSHIP"));
    assert.ok(codes.has("INVALID_NUMBERING_REFERENCE"));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("rejects DOCX archive entry explosions", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "doc-xray-"));
  try {
    const targetPath = await createLimitedZip(path.join(temporary, "limited.docx"));
    const before = await readFile(targetPath);
    await assert.rejects(scanDocument(targetPath, { maxArchiveEntries: 128 }), /entry limit/i);
    assert.equal(hash(await readFile(targetPath)), hash(before));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("rejects XML DOCTYPE and entity declarations in DOCX", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "doc-xray-"));
  try {
    const targetPath = await createEntityDocx(path.join(temporary, "entity.docx"));
    const before = await readFile(targetPath);
    await assert.rejects(scanDocument(targetPath), /DOCTYPE|entities/i);
    assert.equal(hash(await readFile(targetPath)), hash(before));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("rejects oversized Markdown input without changing it", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "doc-xray-"));
  try {
    const targetPath = path.join(temporary, "large.md");
    const content = "#x\n".repeat(2_100);
    await writeFile(targetPath, content, "utf8");
    const before = await readFile(targetPath);
    await assert.rejects(scanMarkdown(targetPath, { maxBytes: 1_000 }), /size limit/i);
    assert.equal(hash(await readFile(targetPath)), hash(before));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
