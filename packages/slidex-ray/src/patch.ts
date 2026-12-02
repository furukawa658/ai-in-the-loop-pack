import path from "node:path";
import type {
  ArtifactShape,
  PatchValidationIssue,
  PatchValidationResult,
  ScanResult,
  XrayPatch,
  XrayPatchSet
} from "@ai-in-the-loop/xray-core";

const SUPPORTED_OPERATIONS = new Set(["move_shape", "resize_shape"]);
const SUPPORTED_ANOMALIES = new Set(["SAFE_MARGIN_VIOLATION", "SHAPE_OVERLAP"]);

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
    if ((target.groupPath?.length ?? 0) > 0) {
      issues.push(issue("GROUP_TARGET_UNSUPPORTED", "Group child geometry cannot be patched in this release.", patch.id));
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

    const geometryIssues = patch.op === "move_shape"
      ? validateMove(patch, target)
      : validateResize(patch, target);
    issues.push(...geometryIssues);
  }

  return { valid: issues.length === 0, issues };
}
