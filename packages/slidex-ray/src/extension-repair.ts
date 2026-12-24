import type { ScanResult, XrayPatchSet } from "@ai-in-the-loop/xray-core";
import {
  createSafeMarginPatchSet,
  type SafeMargin,
  type SlidePatchApplyResult
} from "./patch.js";

export interface RepairWorkflowDependencies {
  confirm(preview: string): Promise<boolean>;
  apply(patchSet: XrayPatchSet): Promise<SlidePatchApplyResult>;
}

export interface RepairWorkflowResult {
  status: "cancelled" | "applied" | "rolled_back" | "rejected" | "failed";
  notification: "info" | "warning" | "error" | "none";
  message: string;
  patchSet?: XrayPatchSet;
  applyResult?: SlidePatchApplyResult;
}

export interface SlidexDiagnosticLike {
  source?: string;
  code?: unknown;
  message: string;
}

export function findSafeMarginAnomalyId(
  scan: ScanResult,
  diagnostic: SlidexDiagnosticLike
): string | undefined {
  if (diagnostic.source !== "SLIDEX-RAY" || diagnostic.code !== "SAFE_MARGIN_VIOLATION") {
    return undefined;
  }
  return scan.anomalies.find((candidate) =>
    candidate.code === "SAFE_MARGIN_VIOLATION"
    && diagnostic.message === `[${candidate.code}] ${candidate.message}`
  )?.id;
}

function percent(value: number): string {
  return `${Math.round(value * 1_000) / 10}%`;
}

export function describeSafeMarginPreview(scan: ScanResult, patchSet: XrayPatchSet): string {
  const patch = patchSet.patches[0];
  if (!patch || patch.op !== "move_shape") {
    throw new Error("Expected one move_shape patch for the preview.");
  }
  const shape = scan.units
    .find((unit) => unit.index === patch.unitIndex)
    ?.shapes.find((candidate) => candidate.id === patch.targetId);
  if (!shape || typeof patch.arguments.x !== "number" || typeof patch.arguments.y !== "number") {
    throw new Error("The patch preview cannot resolve its target geometry.");
  }
  return `Move ${shape.name} on Slide ${patch.unitIndex} from (${percent(shape.box.x)}, ${percent(shape.box.y)}) to (${percent(patch.arguments.x)}, ${percent(patch.arguments.y)}) to fit the configured safe margin. Apply this one-geometry patch?`;
}

export async function runSafeMarginRepair(
  scan: ScanResult,
  anomalyId: string,
  margin: SafeMargin,
  dependencies: RepairWorkflowDependencies
): Promise<RepairWorkflowResult> {
  let patchSet: XrayPatchSet;
  try {
    patchSet = createSafeMarginPatchSet(scan, anomalyId, margin);
  } catch (error: unknown) {
    return {
      status: "failed",
      notification: "error",
      message: error instanceof Error ? error.message : String(error)
    };
  }

  const confirmed = await dependencies.confirm(describeSafeMarginPreview(scan, patchSet));
  if (!confirmed) {
    return {
      status: "cancelled",
      notification: "none",
      message: "SLIDEX-RAY repair cancelled; the PPTX was not changed.",
      patchSet
    };
  }

  try {
    const applyResult = await dependencies.apply(patchSet);
    if (applyResult.status === "applied") {
      return {
        status: "applied",
        notification: "info",
        message: "SLIDEX-RAY applied the safe-margin patch and refreshed the Problems results.",
        patchSet,
        applyResult
      };
    }
    if (applyResult.status === "rolled_back") {
      return {
        status: "rolled_back",
        notification: "warning",
        message: `SLIDEX-RAY rolled back the patch: ${applyResult.reason}`,
        patchSet,
        applyResult
      };
    }
    return {
      status: applyResult.status,
      notification: "error",
      message: `SLIDEX-RAY did not apply the patch: ${applyResult.reason}`,
      patchSet,
      applyResult
    };
  } catch (error: unknown) {
    return {
      status: "failed",
      notification: "error",
      message: `SLIDEX-RAY could not apply the patch: ${error instanceof Error ? error.message : String(error)}`,
      patchSet
    };
  }
}
