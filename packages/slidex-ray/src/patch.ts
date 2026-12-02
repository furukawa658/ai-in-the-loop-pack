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
import { scanPptx, type ScanOptions } from "./scanner.js";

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

export interface SafeMargin {
  left: number;
  right: number;
  top: number;
  bottom: number;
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
  verificationScan?: ScanResult;
  reason: string;
}

export interface SlidePatchRollbackResult {
  schemaVersion: "1.0.0";
  status: "rolled_back" | "rejected" | "failed";
  targetPath: string;
  targetHash: string;
  snapshot: SlidePatchSnapshot;
  verificationScan?: ScanResult;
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

function patchShapeXml(
  slideXml: string,
  patch: XrayPatch,
  target: ArtifactShape,
  canvasWidth: number,
  canvasHeight: number
): string {
  const shapeId = rawShapeId(target.id);
  const idPattern = new RegExp(`<p:cNvPr\\b[^>]*\\bid="${escapeRegExp(shapeId)}"`);
  let matchedShapes = 0;
  const shapePattern = /<p:sp\b[^>]*>[\s\S]*?<\/p:sp>/g;
  const patched = slideXml.replace(shapePattern, (shapeXml) => {
    if (!idPattern.test(shapeXml)) {
      return shapeXml;
    }
    matchedShapes += 1;

    if (patch.op === "move_shape") {
      const x = emu(patch.arguments.x as number, canvasWidth);
      const y = emu(patch.arguments.y as number, canvasHeight);
      const withOffset = shapeXml.replace(
        /<a:off\b[^>]*\/>/,
        `<a:off x="${x}" y="${y}"/>`
      );
      if (withOffset === shapeXml) {
        throw new Error(`Shape ${target.id} has no writable offset.`);
      }
      return withOffset;
    }

    const width = emu(patch.arguments.w as number, canvasWidth);
    const height = emu(patch.arguments.h as number, canvasHeight);
    const withExtent = shapeXml.replace(
      /<a:ext\b[^>]*\/>/,
      `<a:ext cx="${width}" cy="${height}"/>`
    );
    if (withExtent === shapeXml) {
      throw new Error(`Shape ${target.id} has no writable extent.`);
    }
    return withExtent;
  });

  if (matchedShapes !== 1) {
    throw new Error(`Expected one writable shape for ${target.id}, found ${matchedShapes}.`);
  }
  return patched;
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
    safeMargin: options.safeMargin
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
      const slideXmlByPath = new Map<string, string>();
      for (const patch of patchSet.patches) {
        const unit = baseScan.units.find((candidate) => candidate.index === patch.unitIndex);
        const target = unit?.shapes.find((candidate) => candidate.id === patch.targetId);
        if (!unit || !target) {
          throw new Error(`Validated patch target ${patch.targetId} is unavailable.`);
        }
        const originalXml = slideXmlByPath.get(unit.sourcePath)
          ?? strFromU8(files[unit.sourcePath] ?? new Uint8Array());
        if (originalXml.length === 0) {
          throw new Error(`The PPTX is missing ${unit.sourcePath}.`);
        }
        slideXmlByPath.set(
          unit.sourcePath,
          patchShapeXml(originalXml, patch, target, canvas.width, canvas.height)
        );
      }
      for (const [entryPath, xml] of slideXmlByPath) {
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
    verificationScan: lifecycle.verificationScan,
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
  const verificationScan = await scanPptx(targetPath, options);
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
