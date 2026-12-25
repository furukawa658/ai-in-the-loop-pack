import assert from "node:assert/strict";
import test from "node:test";
import { compareUiSnapshots, formatUiSnapshotMarkdown } from "../src/artifacts.js";
import { formatUiDiff } from "../src/diff.js";
import { computeFingerprint } from "../src/fingerprint.js";
import { validateUiScan } from "../src/rules.js";
import type { UiScanDto } from "../src/types.js";

function scan(): UiScanDto {
  return {
    window_title: "Customer registration",
    window_rect: { x: 0, y: 0, w: 800, h: 600 },
    elapsed_ms: 12,
    elements: [
      { id: 1, fp: computeFingerprint("Input", "Customer", { x: 100, y: 100, w: 200, h: 30 }), role: "Input", name: "Customer", value: "", rect: { x: 100, y: 100, w: 200, h: 30 }, enabled: true, focused: true, source: "cdp" },
      { id: 2, fp: computeFingerprint("Button", "Register", { x: 100, y: 200, w: 100, h: 30 }), role: "Button", name: "Register", rect: { x: 100, y: 200, w: 100, h: 30 }, enabled: false, focused: false, source: "cdp" },
      { id: 3, fp: "error", role: "StaticText", name: "Error: Customer is required", rect: { x: 100, y: 140, w: 200, h: 20 }, enabled: true, focused: false, source: "cdp" }
    ]
  };
}

test("fingerprints tolerate 16px layout jitter but separate distinct positions", () => {
  const first = computeFingerprint("Button", "Save", { x: 101, y: 101, w: 80, h: 32 });
  const jitter = computeFingerprint("Button", "Save", { x: 110, y: 109, w: 82, h: 32 });
  const moved = computeFingerprint("Button", "Save", { x: 132, y: 101, w: 80, h: 32 });
  assert.equal(first, jitter);
  assert.notEqual(first, moved);
});

test("UI rules detect error text and missing accessible labels", () => {
  const input = scan();
  input.elements.push({ id: 4, fp: "unlabelled", role: "Button", name: "", rect: { x: 400, y: 20, w: 24, h: 24 }, enabled: true, focused: false, source: "cdp" });
  assert.deepEqual(validateUiScan(input).map((item) => item.ruleId), ["UI-001", "UI-002"]);
});

test("UI-001 ignores successful zero-error status text", () => {
  const input = scan();
  input.elements = [
    { id: 1, fp: "no-errors", role: "Text", name: "No errors found", rect: { x: 100, y: 100, w: 120, h: 20 }, enabled: true, focused: false, source: "cdp" },
    { id: 2, fp: "zero", role: "Text", name: "Error count: 0", rect: { x: 100, y: 130, w: 120, h: 20 }, enabled: true, focused: false, source: "cdp" }
  ];
  assert.deepEqual(validateUiScan(input), []);
});

test("snapshot artifacts compare element-level UI changes", () => {
  const previous = scan();
  const current = structuredClone(previous);
  current.elements[0]!.value = "Sample";
  current.elements[1]!.id = 4;
  current.elements[1]!.name = "Submit";
  current.elements[1]!.fp = computeFingerprint("Button", "Submit", current.elements[1]!.rect);
  current.elements.push({ id: 5, fp: "new", role: "Text", name: "Saved", rect: { x: 100, y: 260, w: 80, h: 20 }, enabled: true, focused: false, source: "cdp" });
  const comparison = compareUiSnapshots(previous, current);
  assert.equal(comparison.modified.length, 1);
  assert.equal(comparison.added.length, 2);
  assert.equal(comparison.removed.length, 1);
  assert.match(formatUiSnapshotMarkdown(current), /Sample/);
  assert.match(formatUiSnapshotMarkdown(current), /\| 5 \| Text \| Saved \|/);
});

test("formatUiDiff reports only state changes", () => {
  const previous = scan();
  const current = structuredClone(previous);
  current.elapsed_ms = 9;
  current.elements[0]!.value = "Sample Corp";
  current.elements[1]!.enabled = true;
  current.elements[2]!.name = "Input accepted";
  current.elements[2]!.fp = "success";
  current.elements.push({ id: 4, fp: "success-new", role: "Text", name: "Saved", rect: { x: 100, y: 250, w: 100, h: 20 }, enabled: true, focused: false, source: "cdp" });
  const patch = formatUiDiff(previous, current, "# Executed: [1] Input via cdp");
  assert.match(patch, /val: "" -> "Sample Corp"/u);
  assert.match(patch, /enabled: false -> true/u);
  assert.match(patch, /\+ \[4\] Text "Saved"/u);
  assert.match(patch, /- \[3\] StaticText "Error: Customer is required"/u);
});
