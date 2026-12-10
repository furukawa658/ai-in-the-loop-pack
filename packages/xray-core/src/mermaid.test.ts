import assert from "node:assert/strict";
import test from "node:test";
import { extractMermaidSourceBlocks, scanMermaidSource } from "./mermaid.js";

test("Mermaid blocks expose correlation metadata", () => {
  const blocks = extractMermaidSourceBlocks([
    "# Architecture",
    "",
    "```mermaid",
    "flowchart LR",
    "A --> B",
    "```"
  ].join("\n"));

  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]?.id, "mermaid-1-ffcb5ba0");
  assert.equal(blocks[0]?.contentStartLine, 4);
  assert.equal(blocks[0]?.endLine, 6);
  assert.equal(blocks[0]?.sourceEndLine, 6);
  assert.equal(blocks[0]?.contentHash, "ffcb5ba0");
  assert.equal(blocks[0]?.contextHeading?.line, 1);
  assert.equal(blocks[0]?.contextHeading?.text, "Architecture");
});

test("Mermaid scan adds relationship and readability findings", () => {
  const findings = scanMermaidSource([
    "flowchart LR",
    `A["${"Very long label ".repeat(8).trim()}"] --> B[Save]`,
    "A --> B",
    "A --> A",
    "C{}"
  ].join("\n"));
  const codes = new Set(findings.map((finding) => finding.code));

  for (const code of ["DIAG-010", "DIAG-011", "DIAG-012", "DIAG-013"]) assert.ok(codes.has(code), code);
  assert.equal(findings.some((finding) => finding.review?.disposition === "ai_review"), true);
  assert.ok(scanMermaidSource("flowchart LR\nA[One]\nA[Two]").some((finding) => finding.review?.disposition === "human_review"));
  assert.ok(scanMermaidSource("graph LR\nA --> B").some((finding) => finding.review?.disposition === "automatic"));
  assert.ok(scanMermaidSource("A --> B").some((finding) => finding.code === "DIAG-009"));
  assert.ok(scanMermaidSource("   ").some((finding) => finding.code === "DIAG-008"));
});
