import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createHumanHandoffPacket } from "../src/handoff.js";
import { scanDocument, scanMarkdown } from "../src/scanner.js";
import { readDocumentSlice } from "../src/slice.js";
import { createEmptyRelationshipFixture, createEntityDocx, createExpansionLimitedZip, createFixtureDocx, createFixtureMarkdown, createLimitedZip, createMalformedHeaderFixture, createRelationshipAuditFixture } from "./fixture.js";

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
      "[Missing](./missing.md)",
      "[Malformed anchor](#bad%ZZ)"
    ].join("\n"), "utf8");

    const result = await scanMarkdown(targetPath);
    const codes = new Set(result.anomalies.map((item) => item.code));
    for (const code of ["EMPTY_HEADING", "CODE_FENCE_LANGUAGE_MISSING", "BROKEN_RELATIVE_LINK", "BROKEN_INTERNAL_LINK"]) {
      assert.ok(codes.has(code), code);
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("reads a Markdown heading subtree with resolved references", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "doc-xray-slice-"));
  try {
    const targetPath = path.join(temporary, "slice.md");
    await writeFile(targetPath, [
      "# Overview",
      "",
      "## Alpha {#alpha}",
      "Inside alpha. See [the shared section](#shared).",
      "",
      "### Child",
      "Inside child.",
      "",
      "## Shared {#shared}",
      "Shared text.",
      "",
      "## End"
    ].join("\n"), "utf8");
    const before = await readFile(targetPath);

    const slice = await readDocumentSlice(targetPath, "md-l3", { resolveReferences: true });

    assert.equal(slice.sourceRange.startLine, 3);
    assert.equal(slice.sourceRange.endLine, 8);
    assert.match(slice.text, /## Alpha/);
    assert.match(slice.text, /### Child/);
    assert.doesNotMatch(slice.text, /## Shared/);
    assert.equal(slice.references.some((block) => block.id === "md-l9"), true);
    assert.equal(slice.blocks.every((block) => block.text === undefined), true);
    const truncated = await readDocumentSlice(targetPath, "md-l3", { maxChars: 12 });
    assert.equal(truncated.text.length, 12);
    assert.equal(truncated.truncated, true);
    const blockLimited = await readDocumentSlice(targetPath, "md-l3", { maxBlocks: 1 });
    assert.equal(blockLimited.blocks.length, 1);
    assert.equal(blockLimited.truncated, true);
    const paragraphOnly = await readDocumentSlice(targetPath, "md-l10");
    assert.match(paragraphOnly.text, /Shared text/);
    assert.doesNotMatch(paragraphOnly.text, /## End/);
    assert.equal(hash(await readFile(targetPath)), hash(before));
    await assert.rejects(readDocumentSlice(targetPath, "md-l3", { expectedTargetHash: "0".repeat(64) }), /CONFLICT/);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("reads a DOCX block without modifying the archive", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "doc-xray-docx-slice-"));
  try {
    const targetPath = await createFixtureDocx(path.join(temporary, "fixture.docx"));
    const before = await readFile(targetPath);

    const slice = await readDocumentSlice(targetPath, "docx-p1", { resolveReferences: true });

    assert.equal(slice.provider, "openxml-docx");
    assert.equal(slice.text, "First paragraph");
    assert.equal(slice.blocks[0]?.id, "docx-p1");
    const headerSlice = await readDocumentSlice(targetPath, "docx-header1");
    assert.equal(headerSlice.text, "Header");
    assert.equal(headerSlice.sourceRange.part, "word/header1.xml");
    assert.equal(hash(await readFile(targetPath)), hash(before));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("creates a human handoff packet for ambiguous findings", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "doc-xray-handoff-"));
  try {
    const targetPath = await createFixtureMarkdown(path.join(temporary, "fixture.md"));
    const before = await readFile(targetPath);

    const packet = await createHumanHandoffPacket(targetPath);

    assert.equal(packet.status, "READY_FOR_HUMAN");
    assert.ok(packet.items.some((item) => item.code === "HEADING_LEVEL_JUMP"));
    assert.ok(packet.items.every((item) => item.question.length > 0 && item.choices.length >= 2));
    assert.ok(packet.items.every((item) => item.choices.every((choice) => choice.agentInstruction.includes("then rescan and diff"))));
    assert.equal(hash(await readFile(targetPath)), hash(before));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("maps DOCX handoff evidence to affected blocks", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "doc-xray-handoff-docx-"));
  try {
    const targetPath = await createFixtureDocx(path.join(temporary, "fixture.docx"));
    const packet = await createHumanHandoffPacket(targetPath);
    const brokenRelationship = packet.items.find((item) => item.evidence.relationshipId === "rId9");
    const invalidNumbering = packet.items.find((item) => item.code === "INVALID_NUMBERING_REFERENCE");

    assert.ok(brokenRelationship?.targetBlocks.some((block) => block.id === "docx-image1"));
    assert.ok(invalidNumbering?.targetBlocks.some((block) => block.id === "docx-p1"));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("does not correlate separate empty DOCX relationship IDs", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "doc-xray-empty-relationship-"));
  try {
    const targetPath = await createEmptyRelationshipFixture(path.join(temporary, "fixture.docx"));
    const headerSlice = await readDocumentSlice(targetPath, "docx-header1");
    const packet = await createHumanHandoffPacket(targetPath);
    const headerFinding = packet.items.find((item) => item.targetBlocks.some((block) => block.id === "docx-header1"));

    assert.equal(headerSlice.sourceRange.part, "word/document.xml");
    assert.equal(headerSlice.text, "");
    assert.ok(headerFinding);
    assert.equal(headerFinding.targetBlocks.some((block) => block.id === "docx-image1"), false);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("truncates Unicode slices without splitting code points", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "doc-xray-unicode-slice-"));
  try {
    const targetPath = path.join(temporary, "unicode.md");
    await writeFile(targetPath, "😀x\nnext", "utf8");
    const slice = await readDocumentSlice(targetPath, "md-l1", { maxChars: 1 });

    assert.equal(slice.text, "😀");
    assert.equal(slice.truncated, true);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("audits DOCX relationship direction and external targets", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "doc-xray-relationship-audit-"));
  try {
    const targetPath = await createRelationshipAuditFixture(path.join(temporary, "fixture.docx"));
    const result = await scanDocument(targetPath);
    const relationshipIds = result.anomalies
      .filter((item) => item.code === "BROKEN_RELATIONSHIP")
      .map((item) => item.evidence.relationshipId);

    assert.ok(relationshipIds.includes("rId9"));
    assert.ok(relationshipIds.includes("rId999"));
    assert.ok(relationshipIds.includes("rId404"));
    assert.equal(relationshipIds.includes("rId10"), false);
    assert.equal(relationshipIds.includes("rId1"), false);
    const imageSlice = await readDocumentSlice(targetPath, "docx-image1", { maxChars: 1 });
    assert.equal(String(imageSlice.blocks[0]?.metrics?.target).length, 256);
    assert.equal(imageSlice.sourceRange.part?.length, 256);
    assert.equal(imageSlice.truncated, true);
    const uppercaseHashSlice = await readDocumentSlice(targetPath, "docx-image1", { expectedTargetHash: imageSlice.targetHash.toUpperCase() });
    assert.equal(uppercaseHashSlice.blockId, "docx-image1");
    const packet = await createHumanHandoffPacket(targetPath);
    const longRelationship = packet.items.find((item) => item.evidence.relationshipId === "rId9");
    assert.equal(String(longRelationship?.evidence.target).length, 256);
    assert.equal(String(longRelationship?.targetBlocks[0]?.metrics?.target).length, 256);
    assert.equal(packet.truncated, true);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("rejects DOCX expansion before reading the full payload", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "doc-xray-expanded-limit-"));
  try {
    const targetPath = await createExpansionLimitedZip(path.join(temporary, "fixture.docx"));
    await assert.rejects(scanDocument(targetPath, { maxExpandedBytes: 100 }), /expanded byte limit/i);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("rejects invalid header XML instead of returning empty text", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "doc-xray-invalid-header-"));
  try {
    const targetPath = await createMalformedHeaderFixture(path.join(temporary, "fixture.docx"));
    await assert.rejects(scanDocument(targetPath), /DOCTYPE|entities/i);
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
    assert.ok(result.anomalies.some((item) => item.evidence.relationshipId === "rId11" && item.evidence.part === "word/header1.xml"));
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

test("rejects line-dense Markdown before retaining unbounded blocks", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "doc-xray-block-limit-"));
  try {
    const targetPath = path.join(temporary, "dense.md");
    await writeFile(targetPath, "x\n".repeat(20_001), "utf8");

    await assert.rejects(scanMarkdown(targetPath), /block limit/i);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
