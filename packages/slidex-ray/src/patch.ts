import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { runPatchLifecycle } from "@ai-in-the-loop/xray-core";
import type {
  ArtifactShape,
  DiffResult,
  PatchLifecycleLimits,
  PatchLifecycleState,
  PatchValidationIssue,
  PatchValidationResult,
  ScanResult,
  XrayPatch,
  XrayPatchSet
} from "@ai-in-the-loop/xray-core";
import { computeTextHash, isCjkFontName } from "./brand.js";
import type { SafeMargin } from "./config.js";
import { scanPptx, scanQualityProfile, type ScanOptions, type SlidexScanResult } from "./scanner.js";

const SUPPORTED_OPERATIONS = new Set([
  "move_shape",
  "resize_shape",
  "move_group_child",
  "resize_group_child",
  "set_text_autofit",
  "shrink_font_size",
  "set_font_family",
  "replace_font_family",
  "replace_text",
  "remove_shape_outline",
  "remove_shape_effects",
  "normalize_table_borders",
  "normalize_table_alignment",
  "set_chart_zero_baseline",
  "remove_chart_gridlines",
  "remove_chart_border"
]);
const OPERATION_ANOMALIES: Record<string, Set<string>> = {
  move_shape: new Set(["SAFE_MARGIN_VIOLATION", "SHAPE_OVERLAP", "ELEMENT_MISALIGNED", "ADJACENT_GAP_TOO_SMALL", "TITLE_CLEARANCE_TOO_SMALL"]),
  resize_shape: new Set(["SAFE_MARGIN_VIOLATION", "SHAPE_OVERLAP", "TEXT_BOX_OVERFLOW_ESTIMATED"]),
  move_group_child: new Set(["GROUP_CHILD_OVERFLOW"]),
  resize_group_child: new Set(["GROUP_CHILD_OVERFLOW"]),
  set_text_autofit: new Set(["TEXT_BOX_OVERFLOW_ESTIMATED", "TEXT_BOX_TIGHT"]),
  shrink_font_size: new Set(["TEXT_BOX_OVERFLOW_ESTIMATED"]),
  set_font_family: new Set(["FONT_INHERITED", "SERIF_FONT_DETECTED"]),
  replace_font_family: new Set(["FONT_FAMILY_NOT_ALLOWED"]),
  replace_text: new Set(["TEXT_BOX_OVERFLOW_ESTIMATED", "SLD-DLV-004"]),
  remove_shape_outline: new Set(["SHAPE_FILL_AND_LINE"]),
  remove_shape_effects: new Set(["SHAPE_SHADOW_DETECTED", "SHAPE_GLOW_DETECTED", "SHAPE_BEVEL_DETECTED", "TEXT_EFFECT_DETECTED"]),
  normalize_table_borders: new Set(["TABLE_GRID_TOO_DENSE"]),
  normalize_table_alignment: new Set(["TABLE_ALIGNMENT_INCONSISTENT"]),
  set_chart_zero_baseline: new Set(["CHART_AXIS_NOT_ZERO"]),
  remove_chart_gridlines: new Set(["CHART_GRIDLINES_EXCESSIVE"]),
  remove_chart_border: new Set(["CHART_BORDER_NOISE"])
};

const SUPPORTED_ANOMALIES = new Set([
  "SAFE_MARGIN_VIOLATION",
  "SHAPE_OVERLAP",
  "GROUP_CHILD_OVERFLOW",
  "TEXT_BOX_OVERFLOW_ESTIMATED",
  "TEXT_BOX_TIGHT",
  "ELEMENT_MISALIGNED",
  "ADJACENT_GAP_TOO_SMALL",
  "TITLE_CLEARANCE_TOO_SMALL",
  "FONT_INHERITED",
  "SERIF_FONT_DETECTED",
  "FONT_FAMILY_NOT_ALLOWED",
  "SLD-DLV-004",
  "SHAPE_FILL_AND_LINE",
  "SHAPE_SHADOW_DETECTED",
  "SHAPE_GLOW_DETECTED",
  "SHAPE_BEVEL_DETECTED",
  "TEXT_EFFECT_DETECTED",
  "TABLE_GRID_TOO_DENSE",
  "TABLE_ALIGNMENT_INCONSISTENT",
  "CHART_AXIS_NOT_ZERO",
  "CHART_GRIDLINES_EXCESSIVE",
  "CHART_BORDER_NOISE"
]);

function issue(code: string, message: string, patchId?: string): PatchValidationIssue {
  return patchId ? { code, patchId, message } : { code, message };
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function hasExactArguments(argumentsValue: Record<string, unknown>, keys: string[]): boolean {
  const actualKeys = Object.keys(argumentsValue).sort();
  const expectedKeys = [...keys].sort();
  return actualKeys.length === expectedKeys.length
    && actualKeys.every((key, index) => key === expectedKeys[index]);
}

function hasAllowedArguments(
  argumentsValue: Record<string, unknown>,
  required: string[],
  optional: string[] = []
): boolean {
  const actualKeys = Object.keys(argumentsValue);
  return required.every((key) => actualKeys.includes(key))
    && actualKeys.every((key) => required.includes(key) || optional.includes(key));
}

function findTarget(scan: ScanResult, patch: XrayPatch): ArtifactShape | undefined {
  return scan.units
    .find((unit) => unit.index === patch.unitIndex)
    ?.shapes.find((shape) => shape.id === patch.targetId);
}

function validateMove(patch: XrayPatch, target: ArtifactShape): PatchValidationIssue[] {
  const argumentsValue = patch.arguments;
  if (!hasExactArguments(argumentsValue, ["x", "y"])
    || !finiteNumber(argumentsValue.x)
    || !finiteNumber(argumentsValue.y)) {
    return [issue("INVALID_ARGUMENTS", "move_shape requires finite numeric x and y arguments.", patch.id)];
  }

  if (argumentsValue.x < 0 || argumentsValue.y < 0
    || argumentsValue.x + target.box.w > 1
    || argumentsValue.y + target.box.h > 1) {
    return [issue("PATCH_OUT_OF_BOUNDS", "The moved shape must remain within the slide canvas.", patch.id)];
  }
  return [];
}

function validateResize(patch: XrayPatch, target: ArtifactShape): PatchValidationIssue[] {
  const argumentsValue = patch.arguments;
  if (!hasExactArguments(argumentsValue, ["w", "h"])
    || !finiteNumber(argumentsValue.w)
    || !finiteNumber(argumentsValue.h)
    || argumentsValue.w <= 0
    || argumentsValue.h <= 0) {
    return [issue("INVALID_ARGUMENTS", "resize_shape requires finite positive w and h arguments.", patch.id)];
  }

  if (target.box.x < 0 || target.box.y < 0
    || target.box.x + argumentsValue.w > 1
    || target.box.y + argumentsValue.h > 1) {
    return [issue("PATCH_OUT_OF_BOUNDS", "The resized shape must remain within the slide canvas.", patch.id)];
  }
  return [];
}

function metricNumber(target: ArtifactShape, key: string): number | undefined {
  const value = target.metrics?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function validateGroupRect(
  patch: XrayPatch,
  target: ArtifactShape,
  canvas: NonNullable<ScanResult["canvas"]>,
  localX: number,
  localY: number,
  localW: number,
  localH: number
): PatchValidationIssue[] {
  const groupChX = metricNumber(target, "groupChXEmu");
  const groupChY = metricNumber(target, "groupChYEmu");
  const groupChW = metricNumber(target, "groupChWEmu");
  const groupChH = metricNumber(target, "groupChHEmu");
  if (groupChX === undefined || groupChY === undefined || groupChW === undefined || groupChH === undefined
    || groupChW <= 0 || groupChH <= 0) {
    return [issue("GROUP_METADATA_UNAVAILABLE", "The scan does not contain a valid parent group transform.", patch.id)];
  }
  const tolerance = 1;
  if (localW <= 0 || localH <= 0
    || localX < groupChX - tolerance || localY < groupChY - tolerance
    || localX + localW > groupChX + groupChW + tolerance
    || localY + localH > groupChY + groupChH + tolerance) {
    return [issue("GROUP_CHILD_OUT_OF_BOUNDS", "The group child must remain inside its parent group's local bounds.", patch.id)];
  }
  void canvas;
  return [];
}

function validateGroupMove(
  patch: XrayPatch,
  target: ArtifactShape,
  canvas: NonNullable<ScanResult["canvas"]>
): PatchValidationIssue[] {
  const argumentsValue = patch.arguments;
  if (!hasAllowedArguments(argumentsValue, ["coordinateSpace", "x", "y"])
    || (argumentsValue.coordinateSpace !== "slide" && argumentsValue.coordinateSpace !== "group_local")
    || !finiteNumber(argumentsValue.x) || !finiteNumber(argumentsValue.y)) {
    return [issue("INVALID_ARGUMENTS", "move_group_child requires coordinateSpace, x, and y.", patch.id)];
  }
  const localW = metricNumber(target, "localWEmu");
  const localH = metricNumber(target, "localHEmu");
  if (localW === undefined || localH === undefined) {
    return [issue("GROUP_METADATA_UNAVAILABLE", "The scan does not contain the child local size.", patch.id)];
  }
  let localX = argumentsValue.x;
  let localY = argumentsValue.y;
  if (argumentsValue.coordinateSpace === "slide") {
    const groupX = metricNumber(target, "groupXEmu");
    const groupY = metricNumber(target, "groupYEmu");
    const groupW = metricNumber(target, "groupWEmu");
    const groupH = metricNumber(target, "groupHEmu");
    const chX = metricNumber(target, "groupChXEmu");
    const chY = metricNumber(target, "groupChYEmu");
    const chW = metricNumber(target, "groupChWEmu");
    const chH = metricNumber(target, "groupChHEmu");
    if ([groupX, groupY, groupW, groupH, chX, chY, chW, chH].some((value) => value === undefined)) {
      return [issue("GROUP_METADATA_UNAVAILABLE", "The scan does not contain a complete parent group transform.", patch.id)];
    }
    localX = Math.round((argumentsValue.x * canvas.width - groupX!) * chW! / groupW! + chX!);
    localY = Math.round((argumentsValue.y * canvas.height - groupY!) * chH! / groupH! + chY!);
  }
  return validateGroupRect(patch, target, canvas, localX, localY, localW, localH);
}

function validateGroupResize(
  patch: XrayPatch,
  target: ArtifactShape,
  canvas: NonNullable<ScanResult["canvas"]>
): PatchValidationIssue[] {
  const argumentsValue = patch.arguments;
  if (!hasAllowedArguments(argumentsValue, ["coordinateSpace", "w", "h"])
    || (argumentsValue.coordinateSpace !== "slide" && argumentsValue.coordinateSpace !== "group_local")
    || !finiteNumber(argumentsValue.w) || !finiteNumber(argumentsValue.h)
    || argumentsValue.w <= 0 || argumentsValue.h <= 0) {
    return [issue("INVALID_ARGUMENTS", "resize_group_child requires coordinateSpace, w, and h.", patch.id)];
  }
  const localX = metricNumber(target, "localXEmu");
  const localY = metricNumber(target, "localYEmu");
  const groupW = metricNumber(target, "groupWEmu");
  const groupH = metricNumber(target, "groupHEmu");
  const chW = metricNumber(target, "groupChWEmu");
  const chH = metricNumber(target, "groupChHEmu");
  if (localX === undefined || localY === undefined || groupW === undefined || groupH === undefined
    || chW === undefined || chH === undefined) {
    return [issue("GROUP_METADATA_UNAVAILABLE", "The scan does not contain a complete parent group transform.", patch.id)];
  }
  const localW = argumentsValue.coordinateSpace === "slide"
    ? Math.round(argumentsValue.w * canvas.width * chW / groupW)
    : argumentsValue.w;
  const localH = argumentsValue.coordinateSpace === "slide"
    ? Math.round(argumentsValue.h * canvas.height * chH / groupH)
    : argumentsValue.h;
  return validateGroupRect(patch, target, canvas, localX, localY, localW, localH);
}

function validateTypography(patch: XrayPatch): PatchValidationIssue[] {
  const argumentsValue = patch.arguments;
  if (patch.op === "set_font_family") {
    if (!hasExactArguments(argumentsValue, ["fontFamily"])
      || typeof argumentsValue.fontFamily !== "string"
      || !argumentsValue.fontFamily.trim()
      || /[<>&]/.test(argumentsValue.fontFamily)) {
      return [issue("INVALID_ARGUMENTS", "set_font_family requires a non-empty fontFamily without XML markup.", patch.id)];
    }
    return [];
  }
  if (patch.op === "replace_font_family") {
    if (!hasExactArguments(argumentsValue, ["expectedFontFamily", "newFontFamily", "scriptSlot"])
      || typeof argumentsValue.expectedFontFamily !== "string"
      || !argumentsValue.expectedFontFamily.trim()
      || typeof argumentsValue.newFontFamily !== "string"
      || !argumentsValue.newFontFamily.trim()
      || !["latin", "ea", "cs"].includes(String(argumentsValue.scriptSlot))
      || /[<>&]/.test(argumentsValue.expectedFontFamily)
      || /[<>&]/.test(argumentsValue.newFontFamily)) {
      return [issue("INVALID_ARGUMENTS", "replace_font_family requires expectedFontFamily, newFontFamily, and scriptSlot.", patch.id)];
    }
    return [];
  }
  if (patch.op === "replace_text") {
    if (!hasAllowedArguments(argumentsValue, ["expectedTextHash", "newText"], ["preserveRunStyle"])
      || typeof argumentsValue.expectedTextHash !== "string"
      || !/^sha256:[0-9a-f]{64}$/i.test(argumentsValue.expectedTextHash)
      || typeof argumentsValue.newText !== "string"
      || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u.test(argumentsValue.newText)
      || (argumentsValue.preserveRunStyle !== undefined && typeof argumentsValue.preserveRunStyle !== "boolean")) {
      return [issue("INVALID_ARGUMENTS", "replace_text requires a SHA-256 expectedTextHash, valid newText, and optional preserveRunStyle.", patch.id)];
    }
    return [];
  }
  if ([
    "remove_shape_outline",
    "remove_shape_effects",
    "normalize_table_borders",
    "normalize_table_alignment",
    "set_chart_zero_baseline",
    "remove_chart_gridlines",
    "remove_chart_border"
  ].includes(patch.op)) {
    return hasExactArguments(argumentsValue, [])
      ? []
      : [issue("INVALID_ARGUMENTS", `${patch.op} does not accept arguments.`, patch.id)];
  }
  if (patch.op === "set_text_autofit") {
    if (!hasAllowedArguments(argumentsValue, ["fontScalePercent"], ["lineSpacingReductionPercent"])
      || !finiteNumber(argumentsValue.fontScalePercent)
      || argumentsValue.fontScalePercent < 50 || argumentsValue.fontScalePercent > 100
      || (argumentsValue.lineSpacingReductionPercent !== undefined
        && (!finiteNumber(argumentsValue.lineSpacingReductionPercent)
          || argumentsValue.lineSpacingReductionPercent < 0
          || argumentsValue.lineSpacingReductionPercent > 20))) {
      return [issue("INVALID_ARGUMENTS", "set_text_autofit requires fontScalePercent 50-100 and optional line spacing reduction 0-20.", patch.id)];
    }
    return [];
  }
  if (!hasAllowedArguments(argumentsValue, ["scaleRatio"], ["minFontSizePt"])
    || !finiteNumber(argumentsValue.scaleRatio)
    || argumentsValue.scaleRatio <= 0.5 || argumentsValue.scaleRatio >= 1
    || (argumentsValue.minFontSizePt !== undefined
      && (!finiteNumber(argumentsValue.minFontSizePt)
        || argumentsValue.minFontSizePt < 6 || argumentsValue.minFontSizePt > 72))) {
    return [issue("INVALID_ARGUMENTS", "shrink_font_size requires scaleRatio in (0.5, 1) and optional minFontSizePt 6-72.", patch.id)];
  }
  return [];
}

export function validateSlidePatchSet(scan: ScanResult, patchSet: XrayPatchSet): PatchValidationResult {
  const issues: PatchValidationIssue[] = [];

  if (scan.domain !== "slidex-ray" || scan.provider !== "openxml-pptx") {
    issues.push(issue("INCOMPATIBLE_SCAN", "The patch set requires an SLIDEX-RAY OpenXML PPTX scan."));
  }
  if (patchSet.schemaVersion !== "1.0.0") {
    issues.push(issue("UNSUPPORTED_PATCH_SCHEMA", `Unsupported patch schema: ${String(patchSet.schemaVersion)}.`));
  }
  if (path.resolve(patchSet.targetPath) !== path.resolve(scan.targetPath)) {
    issues.push(issue("TARGET_PATH_MISMATCH", "The patch target path does not match the scan result."));
  }
  if (patchSet.targetHash !== scan.targetHash) {
    issues.push(issue("STALE_TARGET_HASH", "The PPTX changed after the scan; rescan before applying the patch."));
  }
  if (patchSet.patches.length === 0) {
    issues.push(issue("EMPTY_PATCH_SET", "At least one patch is required."));
  }

  const patchIds = new Set<string>();
  const signatures = new Set<string>();
  for (const patch of patchSet.patches) {
    if (!patch.id || patchIds.has(patch.id)) {
      issues.push(issue("DUPLICATE_PATCH_ID", "Each patch requires a unique non-empty id.", patch.id));
    }
    patchIds.add(patch.id);
    if (!patch.signature || signatures.has(patch.signature)) {
      issues.push(issue("DUPLICATE_PATCH_SIGNATURE", "Each patch requires a unique non-empty signature.", patch.id));
    }
    signatures.add(patch.signature);

    if (!SUPPORTED_OPERATIONS.has(patch.op)) {
      issues.push(issue("UNSUPPORTED_OPERATION", `Operation ${patch.op || "(empty)"} is not allowed.`, patch.id));
      continue;
    }

    const target = findTarget(scan, patch);
    if (!target) {
      issues.push(issue("TARGET_NOT_FOUND", "The target shape does not exist on the requested slide.", patch.id));
      continue;
    }
    const groupDepth = target.groupPath?.length ?? 0;
    const isGroupOperation = patch.op === "move_group_child" || patch.op === "resize_group_child";
    if (isGroupOperation && groupDepth !== 1) {
      issues.push(issue("UNSUPPORTED_GROUP_DEPTH", "Group child patches require a direct child of a top-level group.", patch.id));
      continue;
    }
    if (!isGroupOperation && groupDepth > 0) {
      issues.push(issue("GROUP_TARGET_UNSUPPORTED", "This operation only supports top-level non-group shapes.", patch.id));
      continue;
    }

    const anomaly = scan.anomalies.find((candidate) => candidate.id === patch.anomalyId);
    if (!anomaly) {
      issues.push(issue("ANOMALY_NOT_FOUND", "The patch does not reference an anomaly from the scan result.", patch.id));
      continue;
    }
    if (anomaly.unitIndex !== patch.unitIndex || !anomaly.targetIds.includes(patch.targetId)) {
      issues.push(issue("ANOMALY_TARGET_MISMATCH", "The patch target is not part of the referenced anomaly.", patch.id));
      continue;
    }
    if (!SUPPORTED_ANOMALIES.has(anomaly.code)) {
      issues.push(issue("UNSUPPORTED_ANOMALY", `Anomaly ${anomaly.code} is not patchable in this release.`, patch.id));
      continue;
    }
    if (!OPERATION_ANOMALIES[patch.op]?.has(anomaly.code)) {
      issues.push(issue("OPERATION_ANOMALY_MISMATCH", `Operation ${patch.op} is not allowed for anomaly ${anomaly.code}.`, patch.id));
      continue;
    }
    if (groupDepth > 0 && !["move_group_child", "resize_group_child"].includes(patch.op)) {
      issues.push(issue("GROUP_TARGET_UNSUPPORTED", `Operation ${patch.op} does not support group-child targets.`, patch.id));
      continue;
    }
    if (["normalize_table_borders", "normalize_table_alignment"].includes(patch.op)
      && target.metrics?.isTable !== true) {
      issues.push(issue("TARGET_KIND_MISMATCH", `Operation ${patch.op} requires a PowerPoint table target.`, patch.id));
      continue;
    }
    if (["set_chart_zero_baseline", "remove_chart_gridlines", "remove_chart_border"].includes(patch.op)
      && target.metrics?.isChart !== true) {
      issues.push(issue("TARGET_KIND_MISMATCH", `Operation ${patch.op} requires a chart target.`, patch.id));
      continue;
    }

    let operationIssues: PatchValidationIssue[];
    if (patch.op === "move_shape") {
      operationIssues = validateMove(patch, target);
    } else if (patch.op === "resize_shape") {
      operationIssues = validateResize(patch, target);
    } else if (patch.op === "move_group_child" || patch.op === "resize_group_child") {
      if (!scan.canvas) {
        operationIssues = [issue("CANVAS_UNAVAILABLE", "The scan result does not contain canvas dimensions.", patch.id)];
      } else {
        operationIssues = patch.op === "move_group_child"
          ? validateGroupMove(patch, target, scan.canvas)
          : validateGroupResize(patch, target, scan.canvas);
      }
    } else {
      operationIssues = validateTypography(patch);
    }
    issues.push(...operationIssues);
  }

  return { valid: issues.length === 0, issues };
}

export type { SafeMargin };

export function isRepairableAnomaly(code: string): boolean {
  return code === "SAFE_MARGIN_VIOLATION"
    || [
      "FONT_INHERITED",
      "SERIF_FONT_DETECTED",
      "FONT_FAMILY_NOT_ALLOWED",
      "SLD-DLV-004",
      "TEXT_BOX_OVERFLOW_ESTIMATED",
      "SHAPE_FILL_AND_LINE",
      "SHAPE_SHADOW_DETECTED",
      "SHAPE_GLOW_DETECTED",
      "SHAPE_BEVEL_DETECTED",
      "TEXT_EFFECT_DETECTED",
      "TABLE_GRID_TOO_DENSE",
      "TABLE_ALIGNMENT_INCONSISTENT",
      "CHART_AXIS_NOT_ZERO",
      "CHART_GRIDLINES_EXCESSIVE",
      "CHART_BORDER_NOISE"
    ].includes(code);
}

export function createSafeMarginPatchSet(
  scan: ScanResult,
  anomalyId: string,
  margin: SafeMargin
): XrayPatchSet {
  const anomaly = scan.anomalies.find((candidate) => candidate.id === anomalyId);
  if (!anomaly || anomaly.code !== "SAFE_MARGIN_VIOLATION") {
    throw new Error("The requested diagnostic is not a supported safe-margin finding.");
  }
  if (anomaly.targetIds.length !== 1) {
    throw new Error("The safe-margin finding does not identify exactly one target shape.");
  }
  const targetId = anomaly.targetIds[0];
  const shape = scan.units
    .find((unit) => unit.index === anomaly.unitIndex)
    ?.shapes.find((candidate) => candidate.id === targetId);
  if (!shape || (shape.groupPath?.length ?? 0) > 0) {
    throw new Error("The safe-margin finding does not target a supported non-group shape.");
  }
  const maxX = 1 - margin.right - shape.box.w;
  const maxY = 1 - margin.bottom - shape.box.h;
  if (maxX < margin.left || maxY < margin.top) {
    throw new Error("The target shape is too large to fit inside the configured safe margin.");
  }
  const x = Math.round(Math.max(margin.left, Math.min(shape.box.x, maxX)) * 10_000) / 10_000;
  const y = Math.round(Math.max(margin.top, Math.min(shape.box.y, maxY)) * 10_000) / 10_000;
  return {
    schemaVersion: "1.0.0",
    targetPath: scan.targetPath,
    targetHash: scan.targetHash,
    patches: [{
      id: `safe-margin-${anomaly.id}`,
      signature: `move_shape:${scan.targetHash}:${anomaly.unitIndex}:${shape.id}`,
      anomalyId: anomaly.id,
      op: "move_shape",
      unitIndex: anomaly.unitIndex,
      targetId: shape.id,
      arguments: { x, y },
      rationale: "Move the shape to the nearest position inside the configured safe margin."
    }]
  };
}

export function createRepairPatchSet(scan: ScanResult, anomalyId: string): XrayPatchSet {
  const anomaly = scan.anomalies.find((candidate) => candidate.id === anomalyId);
  if (!anomaly) {
    throw new Error("The requested finding does not exist in the scan report.");
  }
  if (anomaly.code === "SAFE_MARGIN_VIOLATION") {
    return createSafeMarginPatchSet(
      scan,
      anomalyId,
      (scan as Partial<SlidexScanResult>).safeMargin ?? { left: 0.05, right: 0.05, top: 0.06, bottom: 0.07 }
    );
  }
  const unit = scan.units.find((candidate) => candidate.index === anomaly.unitIndex);
  if (!unit) {
    throw new Error("The repair finding does not belong to a scanned slide.");
  }
  const targets = anomaly.targetIds.map((id) => unit.shapes.find((shape) => shape.id === id)).filter(Boolean);
  let target = targets[0];
  let op: string;
  let argumentsValue: Record<string, unknown> = {};
  let rationale: string;
  if (anomaly.code === "FONT_INHERITED" || anomaly.code === "SERIF_FONT_DETECTED") {
    op = "set_font_family";
    argumentsValue = { fontFamily: "Aptos" };
    rationale = "Apply an explicit sans-serif font without changing text content.";
  } else if (anomaly.code === "FONT_FAMILY_NOT_ALLOWED") {
    const expectedFontFamily = String(anomaly.evidence.actualFontFamily ?? "");
    const newFontFamily = String(anomaly.evidence.suggestedFontFamily ?? "");
    if (!expectedFontFamily || !newFontFamily) {
      throw new Error("The brand font finding does not contain a complete replacement mapping.");
    }
    op = "replace_font_family";
    argumentsValue = {
      expectedFontFamily,
      newFontFamily,
      scriptSlot: isCjkFontName(expectedFontFamily) ? "ea" : "latin"
    };
    rationale = "Replace a disallowed font in the matching script slot with the configured brand font.";
  } else if (anomaly.code === "TEXT_BOX_OVERFLOW_ESTIMATED" || anomaly.code === "SLD-DLV-004") {
    throw new Error("This finding requires an agent-authored replacement; use replace_text with the target textHash.");
  } else if (anomaly.code === "SHAPE_FILL_AND_LINE") {
    op = "remove_shape_outline";
    rationale = "Keep the fill and remove the simultaneous outline.";
  } else if (["SHAPE_SHADOW_DETECTED", "SHAPE_GLOW_DETECTED", "SHAPE_BEVEL_DETECTED", "TEXT_EFFECT_DETECTED"].includes(anomaly.code)) {
    op = "remove_shape_effects";
    rationale = "Remove decorative shape or text effects without changing content.";
  } else if (anomaly.code === "TABLE_GRID_TOO_DENSE") {
    op = "normalize_table_borders";
    rationale = "Replace grid borders with a minimal horizontal rule set.";
  } else if (anomaly.code === "TABLE_ALIGNMENT_INCONSISTENT") {
    op = "normalize_table_alignment";
    rationale = "Align text cells left and numeric cells right.";
  } else if (anomaly.code === "CHART_AXIS_NOT_ZERO") {
    op = "set_chart_zero_baseline";
    rationale = "Restore a zero baseline for bar and column comparisons.";
  } else if (anomaly.code === "CHART_GRIDLINES_EXCESSIVE") {
    op = "remove_chart_gridlines";
    rationale = "Remove chart major gridlines without changing data.";
  } else if (anomaly.code === "CHART_BORDER_NOISE") {
    op = "remove_chart_border";
    rationale = "Remove the chart-area border without changing data.";
  } else {
    throw new Error(`Finding ${anomaly.code} has no deterministic repair policy.`);
  }
  if (!target) {
    throw new Error("The repair finding does not identify a target shape.");
  }
  if ((target.groupPath?.length ?? 0) > 0) {
    throw new Error("This deterministic repair does not support group-child targets.");
  }
  const signatureSuffix = op === "replace_font_family"
    ? `:${String(argumentsValue.scriptSlot)}:${String(argumentsValue.expectedFontFamily).toLowerCase()}`
    : "";
  const patch: XrayPatch = {
    id: `repair-${anomaly.id}`,
    signature: `${op}:${scan.targetHash}:${anomaly.unitIndex}:${target.id}${signatureSuffix}`,
    anomalyId: anomaly.id,
    op,
    unitIndex: anomaly.unitIndex,
    targetId: target.id,
    arguments: argumentsValue,
    rationale
  };
  return {
    schemaVersion: "1.0.0",
    targetPath: scan.targetPath,
    targetHash: scan.targetHash,
    patches: [patch]
  };
}

export interface SlidePatchSnapshot {
  path: string;
  hash: string;
  size: number;
}

export interface SlidePatchApplyOptions extends ScanOptions {
  snapshotPath?: string;
  lifecycleLimits?: Partial<PatchLifecycleLimits>;
}

export interface SlidePatchApplyResult {
  schemaVersion: "1.0.0";
  status: "applied" | "rolled_back" | "rejected" | "failed";
  state: PatchLifecycleState;
  attempts: number;
  targetPath: string;
  targetHash: string;
  validation: PatchValidationResult;
  snapshot: SlidePatchSnapshot;
  diff?: DiffResult;
  verificationScan?: SlidexScanResult;
  reason: string;
}

export interface SlidePatchRollbackResult {
  schemaVersion: "1.0.0";
  status: "rolled_back" | "rejected" | "failed";
  targetPath: string;
  targetHash: string;
  snapshot: SlidePatchSnapshot;
  verificationScan?: SlidexScanResult;
  reason: string;
}

export function defaultSlideSnapshotPath(targetPath: string, targetHash: string): string {
  const resolved = path.resolve(targetPath);
  return path.join(
    path.dirname(resolved),
    ".slidex",
    `${path.basename(resolved)}.${targetHash.slice(0, 12)}.${randomUUID()}.snapshot.pptx`
  );
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function rawShapeId(targetId: string): string {
  const match = targetId.match(/-sh(.+)$/);
  if (!match?.[1]) {
    throw new Error(`Cannot derive OpenXML shape ID from ${targetId}.`);
  }
  return match[1];
}

function emu(value: number, canvasSize: number): number {
  return Math.round(value * canvasSize);
}

function numericAttribute(xml: string, tag: string, attribute: string): number | undefined {
  const match = xml.match(new RegExp(`<${tag}\\b[^>]*\\b${attribute}="(-?\\d+)"`));
  if (!match?.[1]) {
    return undefined;
  }
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : undefined;
}

function shapeElementById(xml: string, rawId: string): { xml: string; count: number } {
  const idPattern = new RegExp(`<p:cNvPr\\b[^>]*\\bid="${escapeRegExp(rawId)}"`);
  const matches = [...xml.matchAll(/<p:sp\b[^>]*>[\s\S]*?<\/p:sp>/g)]
    .filter((match) => idPattern.test(match[0]));
  return { xml: matches[0]?.[0] ?? "", count: matches.length };
}

function replaceShapeById(xml: string, target: ArtifactShape, replacement: (shapeXml: string) => string): string {
  const rawId = rawShapeId(target.id);
  const match = shapeElementById(xml, rawId);
  if (match.count !== 1) {
    throw new Error(`Expected one writable shape for ${target.id}, found ${match.count}.`);
  }
  const replaced = replacement(match.xml);
  return xml.replace(match.xml, replaced);
}

function graphicFrameElementById(xml: string, rawId: string): { xml: string; count: number } {
  const idPattern = new RegExp(`<p:cNvPr\\b[^>]*\\bid="${escapeRegExp(rawId)}"`);
  const matches = [...xml.matchAll(/<p:graphicFrame\b[^>]*>[\s\S]*?<\/p:graphicFrame>/g)]
    .filter((match) => idPattern.test(match[0]));
  return { xml: matches[0]?.[0] ?? "", count: matches.length };
}

function replaceGraphicFrameById(
  xml: string,
  target: ArtifactShape,
  replacement: (frameXml: string) => string
): string {
  const match = graphicFrameElementById(xml, rawShapeId(target.id));
  if (match.count !== 1) {
    throw new Error(`Expected one writable graphic frame for ${target.id}, found ${match.count}.`);
  }
  return xml.replace(match.xml, replacement(match.xml));
}

function replaceShapeProperties(shapeXml: string, replacement: (properties: string) => string): string {
  const properties = shapeXml.match(/<p:spPr\b[^>]*>[\s\S]*?<\/p:spPr>/)?.[0];
  if (!properties) {
    throw new Error("The target shape has no writable p:spPr.");
  }
  return shapeXml.replace(properties, replacement(properties));
}

function setFontFamily(shapeXml: string, fontFamily: string): string {
  const escaped = fontFamily.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const fontTags = `<a:latin typeface="${escaped}"/><a:ea typeface="${escaped}"/><a:cs typeface="${escaped}"/>`;
  let replacements = 0;
  const replaced = shapeXml.replace(
    /<a:(rPr|endParaRPr|defRPr)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/a:\1>)/g,
    (_whole, tag: string, attributes: string, body = "") => {
      replacements += 1;
      const withoutFonts = body.replace(/<a:(?:latin|ea|cs)\b[^>]*\/>/g, "");
      // Font elements follow fill and effect elements and precede these in the schema order.
      const following = withoutFonts.match(/<a:(?:sym|hlinkClick|hlinkMouseOver|rtl)\b|<a:extLst>(?:(?!<a:extLst>)[\s\S])*<\/a:extLst>\s*$/);
      const position = following?.index ?? withoutFonts.length;
      return `<a:${tag}${attributes}>${withoutFonts.slice(0, position)}${fontTags}${withoutFonts.slice(position)}</a:${tag}>`;
    }
  );
  if (replacements === 0) {
    throw new Error("The target shape has no explicit text run properties.");
  }
  return replaced;
}

function decodeXml(value: string): string {
  return value
    .replace(/&#(x[0-9a-f]+|\d+);/giu, (match, encoded: string) => {
      const number = encoded.toLowerCase().startsWith("x")
        ? Number.parseInt(encoded.slice(1), 16)
        : Number.parseInt(encoded, 10);
      return Number.isFinite(number) ? String.fromCodePoint(number) : match;
    })
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function paragraphText(paragraphXml: string): string {
  let output = "";
  for (const match of paragraphXml.matchAll(/<a:(r|fld|br)\b[^>]*(?:\/>|>[\s\S]*?<\/a:\1>)/gu)) {
    if (match[1] === "br") {
      output += "\n";
      continue;
    }
    for (const text of match[0].matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/gu)) {
      output += decodeXml(text[1] ?? "");
    }
  }
  return output;
}

function shapePlainText(shapeXml: string): string {
  const body = shapeXml.match(/<p:txBody\b[^>]*>[\s\S]*?<\/p:txBody>/u)?.[0] ?? "";
  return [...body.matchAll(/<a:p\b[^>]*>[\s\S]*?<\/a:p>/gu)]
    .map((match) => paragraphText(match[0]))
    .join("\n")
    .trim();
}

function replaceParagraphText(paragraphXml: string, text: string, preserveRunStyle: boolean): string {
  const properties = paragraphXml.match(/<a:pPr\b[^>]*(?:\/>|>[\s\S]*?<\/a:pPr>)/u)?.[0] ?? "";
  const endProperties = paragraphXml.match(/<a:endParaRPr\b[^>]*(?:\/>|>[\s\S]*?<\/a:endParaRPr>)/u)?.[0] ?? "";
  const runProperties = preserveRunStyle
    ? paragraphXml.match(/<a:rPr\b[^>]*(?:\/>|>[\s\S]*?<\/a:rPr>)/u)?.[0] ?? ""
    : "";
  const escaped = escapeXml(text);
  const preserveSpace = /^\s|\s$/u.test(text) ? ' xml:space="preserve"' : "";
  return `<a:p>${properties}<a:r>${runProperties}<a:t${preserveSpace}>${escaped}</a:t></a:r>${endProperties}</a:p>`;
}

function replaceShapeText(shapeXml: string, expectedTextHash: string, newText: string, preserveRunStyle: boolean): string {
  const txBody = shapeXml.match(/<p:txBody\b[^>]*>[\s\S]*?<\/p:txBody>/u)?.[0];
  if (!txBody) {
    throw new Error("The target shape has no writable p:txBody.");
  }
  const beforeText = shapePlainText(shapeXml);
  if (computeTextHash(beforeText) !== expectedTextHash) {
    throw new Error("SLIDEX_STALE_TEXT_HASH: The shape text changed after planning; rescan before applying replace_text.");
  }
  const paragraphs = [...txBody.matchAll(/<a:p\b[^>]*>[\s\S]*?<\/a:p>/gu)].map((match) => match[0]);
  if (paragraphs.length === 0) {
    throw new Error("The target shape contains no writable paragraph.");
  }
  const replacementLines = newText.replace(/\r\n/gu, "\n").split("\n");
  const lastTemplate = paragraphs.at(-1)!;
  const replacements = replacementLines.map((line, index) => replaceParagraphText(
    paragraphs[index] ?? lastTemplate,
    line,
    preserveRunStyle
  ));
  const firstParagraph = paragraphs[0]!;
  const lastParagraph = paragraphs.at(-1)!;
  const start = txBody.indexOf(firstParagraph);
  const end = txBody.indexOf(lastParagraph) + lastParagraph.length;
  const updatedBody = `${txBody.slice(0, start)}${replacements.join("")}${txBody.slice(end)}`;
  return shapeXml.replace(txBody, updatedBody);
}

function replaceFontFamily(
  shapeXml: string,
  expectedFontFamily: string,
  newFontFamily: string,
  scriptSlot: "latin" | "ea" | "cs"
): string {
  let replacements = 0;
  const pattern = new RegExp(`<a:${scriptSlot}\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/a:${scriptSlot}>)`, "gu");
  const updated = shapeXml.replace(pattern, (whole, attributes: string, children: string | undefined) => {
    const typeface = attributes.match(/\btypeface="([^"]*)"/u)?.[1];
    if (!typeface || decodeXml(typeface).toLowerCase() !== expectedFontFamily.toLowerCase()) {
      return whole;
    }
    replacements += 1;
    const keptAttributes = attributes
      .replace(/\s+(?:typeface|panose|pitchFamily|charset)="[^"]*"/giu, "")
      .trimEnd();
    const open = `<a:${scriptSlot}${keptAttributes} typeface="${escapeXml(newFontFamily)}"`;
    return children === undefined ? `${open}/>` : `${open}>${children}</a:${scriptSlot}>`;
  });
  if (replacements === 0) {
    throw new Error(`SLIDEX_STALE_FONT_TARGET: Expected ${expectedFontFamily} in the ${scriptSlot} slot, but it was not found.`);
  }
  return updated;
}

// Explicit empty values override the theme style; deleting the element would let p:style draw it again.
function overrideShapeProperty(properties: string, element: string, remove: RegExp, following: RegExp): string {
  const inner = properties.replace(/^<p:spPr\b[^>]*>|<\/p:spPr>$/g, "");
  const extensions = inner.match(/<a:extLst>(?:(?!<a:extLst>)[\s\S])*<\/a:extLst>\s*$/)?.[0] ?? "";
  const head = inner.slice(0, inner.length - extensions.length).replace(remove, "");
  const position = head.match(following)?.index ?? head.length;
  const open = properties.match(/^<p:spPr\b[^>]*>/)![0];
  return `${open}${head.slice(0, position)}${element}${head.slice(position)}${extensions}</p:spPr>`;
}

function removeShapeOutline(shapeXml: string): string {
  return replaceShapeProperties(shapeXml, (properties) => overrideShapeProperty(
    properties,
    "<a:ln><a:noFill/></a:ln>",
    /<a:ln\b(?:[^>]*?\/>|[^>]*(?<!\/)>[\s\S]*?<\/a:ln>)/g,
    /<a:(?:effectLst|effectDag|scene3d|sp3d)\b/
  ));
}

function removeShapeEffects(shapeXml: string): string {
  const effects = /<a:effectLst\b(?:[^>]*?\/>|[^>]*(?<!\/)>[\s\S]*?<\/a:effectLst>)/g;
  const bevels = /<a:sp3d\b(?:[^>]*?\/>|[^>]*(?<!\/)>[\s\S]*?<\/a:sp3d>)/g;
  return replaceShapeProperties(shapeXml.replace(effects, "").replace(bevels, ""), (properties) => overrideShapeProperty(
    properties,
    "<a:effectLst/>",
    effects,
    /<a:(?:scene3d|sp3d)\b/
  ));
}

function normalizeTableBorders(frameXml: string): string {
  const borders = ["lnL", "lnR", "lnT"];
  return frameXml.replace(/<a:tcPr\b([^>]*?)(?:\/>|>([\s\S]*?)<\/a:tcPr>)/g, (
    _whole,
    attributes: string,
    body = ""
  ) => {
    let next = body.replace(/<a:(?:lnL|lnR|lnT|lnB)\b[^>]*(?:\/>|>[\s\S]*?<\/a:(?:lnL|lnR|lnT|lnB)>)/g, "");
    for (const border of borders) {
      next = next.replace(new RegExp(`<a:${border}\\b[\\s\\S]*?<\\/a:${border}>`, "g"), "");
    }
    return `<a:tcPr${attributes}>${next}<a:lnB w="19050"><a:solidFill><a:srgbClr val="373737"/></a:solidFill></a:lnB></a:tcPr>`;
  });
}

function isNumericTableText(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length > 0
    && /\d/.test(trimmed)
    && [...trimmed].every((character) => /[\d,.%+\-$¥€ /]/.test(character));
}

function normalizeTableAlignment(frameXml: string): string {
  return frameXml.replace(/<a:tc\b[^>]*>[\s\S]*?<\/a:tc>/g, (cellXml) => {
    const text = [...cellXml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)]
      .map((match) => match[1])
      .join(" ");
    const alignment = isNumericTableText(text) ? "r" : "l";
    return cellXml.replace(/<a:p\b[^>]*>[\s\S]*?<\/a:p>/g, (paragraphXml) => {
      const paragraphProperties = paragraphXml.match(/<a:pPr\b[^>]*(?:\/>|>[\s\S]*?<\/a:pPr>)/)?.[0];
      if (paragraphProperties) {
        const updated = paragraphProperties.replace(/\balgn="[^"]*"/g, "")
          .replace(/^<a:pPr\b([^>]*?)(?:\/>|>([\s\S]*?)<\/a:pPr>)$/, (_match, attributes: string, body = "") =>
            `<a:pPr${attributes} algn="${alignment}">${body}</a:pPr>`);
        return paragraphXml.replace(paragraphProperties, updated);
      }
      return paragraphXml.replace("<a:p>", `<a:p><a:pPr algn="${alignment}"/>`);
    });
  });
}

function normalizeChartMinimum(chartXml: string): string {
  return chartXml.replace(/<c:valAx\b[^>]*>[\s\S]*?<\/c:valAx>/g, (axisXml) => {
    if (/<c:min\b/.test(axisXml)) {
      return axisXml.replace(/<c:min\b[^>]*(?:\/>|>[\s\S]*?<\/c:min>)/, '<c:min val="0"/>');
    }
    return axisXml.replace("<c:scaling>", '<c:scaling><c:min val="0"/>');
  });
}

function removeChartGridlines(chartXml: string): string {
  return chartXml.replace(/<c:majorGridlines\b[^>]*(?:\/>|>[\s\S]*?<\/c:majorGridlines>)/g, "");
}

function removeChartBorder(chartXml: string): string {
  const chartProperties = chartXml.match(/<c:spPr\b[^>]*>[\s\S]*?<\/c:spPr>/)?.[0];
  if (!chartProperties) {
    return chartXml;
  }
  return chartXml.replace(chartProperties, chartProperties.replace(
    /<a:ln\b[^>]*(?:\/>|>[\s\S]*?<\/a:ln>)/g,
    "<a:ln><a:noFill/></a:ln>"
  ));
}

function setShapeOffset(shapeXml: string, x: number, y: number, targetId: string): string {
  const replaced = shapeXml.replace(/<a:off\b[^>]*\/>/, `<a:off x="${Math.round(x)}" y="${Math.round(y)}"/>`);
  if (replaced === shapeXml) {
    throw new Error(`Shape ${targetId} has no writable offset.`);
  }
  return replaced;
}

function setShapeExtent(shapeXml: string, width: number, height: number, targetId: string): string {
  const replaced = shapeXml.replace(/<a:ext\b[^>]*\/>/, `<a:ext cx="${Math.round(width)}" cy="${Math.round(height)}"/>`);
  if (replaced === shapeXml) {
    throw new Error(`Shape ${targetId} has no writable extent.`);
  }
  return replaced;
}

function setTextAutofit(shapeXml: string, fontScalePercent: number, lineSpacingReductionPercent: number): string {
  const bodyPrMatch = shapeXml.match(/<a:bodyPr\b[^>]*(?:\/>|>[\s\S]*?<\/a:bodyPr>)/);
  if (!bodyPrMatch) {
    throw new Error("The target shape has no writable a:bodyPr.");
  }
  const original = bodyPrMatch[0];
  const attributes = original.match(/^<a:bodyPr\b([^>]*?)(?:\s*\/?>)/)?.[1] ?? "";
  const existingChildren = original.endsWith("/>")
    ? ""
    : original.replace(/^<a:bodyPr\b[^>]*>/, "").replace(/<\/a:bodyPr>$/, "");
  const contentWithoutFit = existingChildren.replace(/<a:(?:noAutofit|spAutoFit|normAutofit)\b[^>]*\/>/g, "");
  const normAutofit = `<a:normAutofit fontScale="${Math.round(fontScalePercent * 1_000)}" lnSpcReduction="${Math.round(lineSpacingReductionPercent * 1_000)}"/>`;
  const followingProperty = contentWithoutFit.search(/<a:(?:scene3d|sp3d|flatTx|extLst)\b/);
  const content = followingProperty >= 0
    ? `${contentWithoutFit.slice(0, followingProperty)}${normAutofit}${contentWithoutFit.slice(followingProperty)}`
    : `${contentWithoutFit}${normAutofit}`;
  return shapeXml.replace(original, `<a:bodyPr${attributes}>${content}</a:bodyPr>`);
}

function shrinkFontSizes(shapeXml: string, scaleRatio: number, minFontSizePt: number): string {
  const fontPattern = /(<a:(?:rPr|defRPr|endParaRPr)\b[^>]*\bsz=")(\d+)(")/g;
  const matches = [...shapeXml.matchAll(fontPattern)];
  if (matches.length === 0) {
    throw new Error("The target shape has no explicit font sizes to shrink.");
  }
  const replacementSizes = matches.map((match) => Math.round((Number(match[2]) * scaleRatio) / 50) * 50);
  if (replacementSizes.some((size) => size < minFontSizePt * 100)) {
    throw new Error(`MIN_FONT_SIZE_VIOLATION: A font run would fall below ${minFontSizePt}pt.`);
  }
  let replacementIndex = 0;
  return shapeXml.replace(fontPattern, (_match, prefix: string, _size: string, suffix: string) => {
    const replacement = replacementSizes[replacementIndex++];
    return `${prefix}${replacement}${suffix}`;
  });
}

function patchGraphicFrameXml(slideXml: string, patch: XrayPatch, target: ArtifactShape): string {
  return replaceGraphicFrameById(slideXml, target, (frameXml) => {
    if (patch.op === "set_font_family") {
      return setFontFamily(frameXml, patch.arguments.fontFamily as string);
    }
    if (patch.op === "normalize_table_borders") {
      return normalizeTableBorders(frameXml);
    }
    if (patch.op === "normalize_table_alignment") {
      return normalizeTableAlignment(frameXml);
    }
    throw new Error(`Operation ${patch.op} is not supported for graphic frames.`);
  });
}

function patchChartXml(chartXml: string, patch: XrayPatch): string {
  if (patch.op === "set_chart_zero_baseline") {
    return normalizeChartMinimum(chartXml);
  }
  if (patch.op === "remove_chart_gridlines") {
    return removeChartGridlines(chartXml);
  }
  if (patch.op === "remove_chart_border") {
    return removeChartBorder(chartXml);
  }
  throw new Error(`Operation ${patch.op} is not a chart repair.`);
}

function patchTopLevelShapeXml(
  slideXml: string,
  patch: XrayPatch,
  target: ArtifactShape,
  canvasWidth: number,
  canvasHeight: number
): string {
  return replaceShapeById(slideXml, target, (shapeXml) => {
    if (patch.op === "set_font_family") {
      return setFontFamily(shapeXml, patch.arguments.fontFamily as string);
    }
    if (patch.op === "replace_font_family") {
      return replaceFontFamily(
        shapeXml,
        patch.arguments.expectedFontFamily as string,
        patch.arguments.newFontFamily as string,
        patch.arguments.scriptSlot as "latin" | "ea" | "cs"
      );
    }
    if (patch.op === "replace_text") {
      return replaceShapeText(
        shapeXml,
        patch.arguments.expectedTextHash as string,
        patch.arguments.newText as string,
        patch.arguments.preserveRunStyle !== false
      );
    }
    if (patch.op === "remove_shape_outline") {
      return removeShapeOutline(shapeXml);
    }
    if (patch.op === "remove_shape_effects") {
      return removeShapeEffects(shapeXml);
    }
    if (patch.op === "move_shape") {
      return setShapeOffset(
        shapeXml,
        emu(patch.arguments.x as number, canvasWidth),
        emu(patch.arguments.y as number, canvasHeight),
        target.id
      );
    }
    if (patch.op === "resize_shape") {
      return setShapeExtent(
        shapeXml,
        emu(patch.arguments.w as number, canvasWidth),
        emu(patch.arguments.h as number, canvasHeight),
        target.id
      );
    }
    if (patch.op === "set_text_autofit") {
      return setTextAutofit(
        shapeXml,
        patch.arguments.fontScalePercent as number,
        (patch.arguments.lineSpacingReductionPercent as number | undefined) ?? 0
      );
    }
    return shrinkFontSizes(
      shapeXml,
      patch.arguments.scaleRatio as number,
      (patch.arguments.minFontSizePt as number | undefined) ?? 10
    );
  });
}

function patchGroupChildXml(
  slideXml: string,
  patch: XrayPatch,
  target: ArtifactShape,
  canvasWidth: number,
  canvasHeight: number
): string {
  const groupId = target.groupPath?.[0];
  if (!groupId || (target.groupPath?.length ?? 0) !== 1) {
    throw new Error("Only direct children of top-level groups can be patched.");
  }
  const groupIdPattern = new RegExp(`<p:cNvPr\\b[^>]*\\bid="${escapeRegExp(groupId)}"`);
  const groupMatches = [...slideXml.matchAll(/<p:grpSp\b[^>]*>[\s\S]*?<\/p:grpSp>/g)]
    .filter((match) => groupIdPattern.test(match[0]));
  if (groupMatches.length !== 1) {
    throw new Error(`Expected one writable group ${groupId}, found ${groupMatches.length}.`);
  }
  const groupXml = groupMatches[0]![0];
  if ((groupXml.match(/<p:grpSp\b/g) ?? []).length !== 1) {
    throw new Error(`UNSUPPORTED_NESTED_GROUP: Group ${groupId} contains nested groups.`);
  }
  const groupPr = groupXml.match(/<p:grpSpPr\b[^>]*>[\s\S]*?<\/p:grpSpPr>/)?.[0] ?? "";
  const transform = groupPr.match(/<a:xfrm\b[^>]*>[\s\S]*?<\/a:xfrm>/)?.[0] ?? "";
  const offX = numericAttribute(transform, "a:off", "x");
  const offY = numericAttribute(transform, "a:off", "y");
  const extW = numericAttribute(transform, "a:ext", "cx");
  const extH = numericAttribute(transform, "a:ext", "cy");
  const chX = numericAttribute(transform, "a:chOff", "x");
  const chY = numericAttribute(transform, "a:chOff", "y");
  const chW = numericAttribute(transform, "a:chExt", "cx");
  const chH = numericAttribute(transform, "a:chExt", "cy");
  if ([offX, offY, extW, extH, chX, chY, chW, chH].some((value) => value === undefined)
    || extW! <= 0 || extH! <= 0 || chW! <= 0 || chH! <= 0) {
    throw new Error("The target group has no complete valid transform.");
  }

  const patchedGroup = replaceShapeById(groupXml, target, (shapeXml) => {
    const shapeX = numericAttribute(shapeXml, "a:off", "x");
    const shapeY = numericAttribute(shapeXml, "a:off", "y");
    const shapeW = numericAttribute(shapeXml, "a:ext", "cx");
    const shapeH = numericAttribute(shapeXml, "a:ext", "cy");
    if (shapeX === undefined || shapeY === undefined || shapeW === undefined || shapeH === undefined) {
      throw new Error("The target group child has no complete valid transform.");
    }
    const coordinateSpace = patch.arguments.coordinateSpace;
    if (patch.op === "move_group_child") {
      const x = coordinateSpace === "slide"
        ? (patch.arguments.x as number) * canvasWidth
        : patch.arguments.x as number;
      const y = coordinateSpace === "slide"
        ? (patch.arguments.y as number) * canvasHeight
        : patch.arguments.y as number;
      const localX = coordinateSpace === "slide"
        ? (x - offX!) * chW! / extW! + chX!
        : x;
      const localY = coordinateSpace === "slide"
        ? (y - offY!) * chH! / extH! + chY!
        : y;
      return setShapeOffset(shapeXml, localX, localY, target.id);
    }
    const width = coordinateSpace === "slide"
      ? (patch.arguments.w as number) * canvasWidth * chW! / extW!
      : patch.arguments.w as number;
    const height = coordinateSpace === "slide"
      ? (patch.arguments.h as number) * canvasHeight * chH! / extH!
      : patch.arguments.h as number;
    return setShapeExtent(shapeXml, width, height, target.id);
  });
  return slideXml.replace(groupXml, patchedGroup);
}

function patchShapeXml(
  slideXml: string,
  patch: XrayPatch,
  target: ArtifactShape,
  canvasWidth: number,
  canvasHeight: number
): string {
  if (patch.op === "normalize_table_borders"
    || patch.op === "normalize_table_alignment"
    || (patch.op === "set_font_family" && target.metrics?.isTable === true)) {
    return patchGraphicFrameXml(slideXml, patch, target);
  }
  if (patch.op === "move_group_child" || patch.op === "resize_group_child") {
    return patchGroupChildXml(slideXml, patch, target, canvasWidth, canvasHeight);
  }
  return patchTopLevelShapeXml(slideXml, patch, target, canvasWidth, canvasHeight);
}

async function atomicReplace(targetPath: string, bytes: Uint8Array, signal?: AbortSignal): Promise<void> {
  const directory = path.dirname(targetPath);
  const temporaryPath = path.join(directory, `.${path.basename(targetPath)}.${randomUUID()}.tmp`);
  await writeFile(temporaryPath, bytes, { flag: "wx", signal });
  try {
    signal?.throwIfAborted();
    await rename(temporaryPath, targetPath);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

export async function applySlidePatchSet(
  baseScan: ScanResult,
  patchSet: XrayPatchSet,
  options: SlidePatchApplyOptions = {}
): Promise<SlidePatchApplyResult> {
  const targetPath = path.resolve(patchSet.targetPath);
  const sourceBytes = await readFile(targetPath);
  const sourceHash = sha256(sourceBytes);
  const snapshotPath = options.snapshotPath ? path.resolve(options.snapshotPath) : targetPath;
  const persistSnapshot = snapshotPath !== targetPath;
  const scanOptions: ScanOptions = {
    includeHidden: options.includeHidden,
    profile: options.profile ?? scanQualityProfile(baseScan),
    safeMargin: options.safeMargin ?? (baseScan as Partial<SlidexScanResult>).safeMargin,
    configPath: options.configPath ?? (baseScan as Partial<SlidexScanResult>).configPath ?? undefined
  };
  const canvas = baseScan.canvas;

  const lifecycle = await runPatchLifecycle({
    baseScan,
    patchSet,
    source: { hash: sourceHash, size: sourceBytes.byteLength },
    limits: options.lifecycleLimits,
    validate: () => {
      const validation = validateSlidePatchSet(baseScan, patchSet);
      if (sourceHash !== patchSet.targetHash || sourceHash !== baseScan.targetHash) {
        validation.issues.push(issue("STALE_CURRENT_FILE", "The PPTX changed after the patch set was prepared."));
        validation.valid = false;
      }
      if (!canvas) {
        validation.issues.push(issue("CANVAS_UNAVAILABLE", "The scan result does not contain canvas dimensions."));
        validation.valid = false;
      }
      return validation;
    },
    snapshot: async (signal) => {
      if (persistSnapshot) {
        await mkdir(path.dirname(snapshotPath), { recursive: true });
        await writeFile(snapshotPath, sourceBytes, { flag: "wx", signal });
      }
      return { path: snapshotPath, hash: sourceHash, size: sourceBytes.byteLength };
    },
    apply: async (_snapshot, _attempt, signal) => {
      if (!canvas) {
        throw new Error("The scan result does not contain canvas dimensions.");
      }
      const files = unzipSync(sourceBytes) as Record<string, Uint8Array>;
      const xmlByPath = new Map<string, string>();
      for (const patch of patchSet.patches) {
        const unit = baseScan.units.find((candidate) => candidate.index === patch.unitIndex);
        const target = unit?.shapes.find((candidate) => candidate.id === patch.targetId);
        if (!unit || !target) {
          throw new Error(`Validated patch target ${patch.targetId} is unavailable.`);
        }
        const chartOperation = [
          "set_chart_zero_baseline",
          "remove_chart_gridlines",
          "remove_chart_border"
        ].includes(patch.op);
        const chartPath = target.metrics?.chartPartPath;
        if (chartOperation && typeof chartPath !== "string") {
          throw new Error(`Chart repair target ${patch.targetId} has no chartPartPath.`);
        }
        const entryPath = chartOperation ? chartPath as string : unit.sourcePath;
        const originalXml = xmlByPath.get(entryPath)
          ?? strFromU8(files[entryPath] ?? new Uint8Array());
        if (originalXml.length === 0) {
          throw new Error(`The PPTX is missing ${entryPath}.`);
        }
        xmlByPath.set(entryPath, chartOperation
          ? patchChartXml(originalXml, patch)
          : patchShapeXml(originalXml, patch, target, canvas.width, canvas.height));
      }
      for (const [entryPath, xml] of xmlByPath) {
        files[entryPath] = strToU8(xml);
      }
      const patchedBytes = zipSync(files);
      await atomicReplace(targetPath, patchedBytes, signal);
      return { hash: sha256(patchedBytes), size: patchedBytes.byteLength };
    },
    rescan: async () => scanPptx(targetPath, scanOptions),
    rollback: async (_snapshot, signal) => {
      await atomicReplace(targetPath, sourceBytes, signal);
      return scanPptx(targetPath, scanOptions);
    },
    requiresHumanReview: () => false
  });

  const fallbackSnapshot = { path: snapshotPath, hash: sourceHash, size: sourceBytes.byteLength };
  const status = lifecycle.status === "human_review" ? "failed" : lifecycle.status;
  const validation = lifecycle.validation.valid || sourceHash === patchSet.targetHash
    ? lifecycle.validation
    : {
        ...lifecycle.validation,
        valid: false,
        issues: lifecycle.validation.issues.some((candidate) => candidate.code === "STALE_CURRENT_FILE")
          ? lifecycle.validation.issues
          : [...lifecycle.validation.issues, issue("STALE_CURRENT_FILE", "The PPTX changed after the patch set was prepared.")]
      };
  return {
    schemaVersion: "1.0.0",
    status,
    state: lifecycle.state,
    attempts: lifecycle.attempts,
    targetPath,
    targetHash: lifecycle.verificationScan?.targetHash ?? sourceHash,
    validation,
    snapshot: lifecycle.snapshot ?? fallbackSnapshot,
    diff: lifecycle.diff,
    verificationScan: lifecycle.verificationScan as SlidexScanResult | undefined,
    reason: lifecycle.reason
  };
}

export async function rollbackSlidePatch(
  applied: SlidePatchApplyResult,
  options: ScanOptions = {}
): Promise<SlidePatchRollbackResult> {
  const targetPath = path.resolve(applied.targetPath);
  const currentBytes = await readFile(targetPath);
  const currentHash = sha256(currentBytes);
  if (applied.status !== "applied") {
    return {
      schemaVersion: "1.0.0",
      status: "rejected",
      targetPath,
      targetHash: currentHash,
      snapshot: applied.snapshot,
      reason: "Only a successfully applied patch result can be rolled back."
    };
  }
  if (currentHash !== applied.targetHash) {
    return {
      schemaVersion: "1.0.0",
      status: "rejected",
      targetPath,
      targetHash: currentHash,
      snapshot: applied.snapshot,
      reason: "The target PPTX changed after apply; rollback was rejected to avoid overwriting newer work."
    };
  }

  const snapshotPath = path.resolve(applied.snapshot.path);
  if (snapshotPath === targetPath) {
    return {
      schemaVersion: "1.0.0",
      status: "rejected",
      targetPath,
      targetHash: currentHash,
      snapshot: applied.snapshot,
      reason: "The apply result does not reference a persisted snapshot."
    };
  }
  const snapshotBytes = await readFile(snapshotPath);
  if (sha256(snapshotBytes) !== applied.snapshot.hash || snapshotBytes.byteLength !== applied.snapshot.size) {
    return {
      schemaVersion: "1.0.0",
      status: "rejected",
      targetPath,
      targetHash: currentHash,
      snapshot: applied.snapshot,
      reason: "The persisted snapshot does not match the recorded hash and size."
    };
  }

  await atomicReplace(targetPath, snapshotBytes);
  const verificationScan = await scanPptx(targetPath, {
    ...options,
    profile: options.profile ?? scanQualityProfile(applied.verificationScan ?? applied as unknown as ScanResult),
    safeMargin: options.safeMargin ?? applied.verificationScan?.safeMargin,
    configPath: options.configPath
      ?? (applied.verificationScan as Partial<SlidexScanResult> | undefined)?.configPath
      ?? undefined
  });
  if (verificationScan.targetHash !== applied.snapshot.hash) {
    return {
      schemaVersion: "1.0.0",
      status: "failed",
      targetPath,
      targetHash: verificationScan.targetHash,
      snapshot: applied.snapshot,
      verificationScan,
      reason: "Rollback changed the file but the restored hash did not match the snapshot."
    };
  }
  return {
    schemaVersion: "1.0.0",
    status: "rolled_back",
    targetPath,
    targetHash: verificationScan.targetHash,
    snapshot: applied.snapshot,
    verificationScan,
    reason: "The exact snapshot was restored and verified by rescan."
  };
}
