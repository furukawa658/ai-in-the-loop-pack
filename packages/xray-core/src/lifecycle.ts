import { diffScanResults } from "./diff.js";
import type {
  DiffResult,
  PatchLifecycleLimits,
  PatchLifecycleResult,
  PatchSnapshot,
  PatchValidationIssue,
  PatchValidationResult,
  ScanResult,
  XrayPatchSet
} from "./types.js";

export const DEFAULT_PATCH_LIFECYCLE_LIMITS: PatchLifecycleLimits = {
  maxAttempts: 1,
  maxPatches: 16,
  maxSourceBytes: 100 * 1024 * 1024,
  timeoutMs: 30_000,
  maxOutputExpansionRatio: 1.25
};

export interface PatchLifecycleSource {
  hash: string;
  size: number;
}

export interface PatchLifecycleApplyOutput {
  hash: string;
  size: number;
}

export interface PatchLifecycleAdapter<TSnapshot extends PatchSnapshot> {
  baseScan: ScanResult;
  patchSet: XrayPatchSet;
  source: PatchLifecycleSource;
  limits?: Partial<PatchLifecycleLimits>;
  validate(signal: AbortSignal): PatchValidationResult | Promise<PatchValidationResult>;
  snapshot(signal: AbortSignal): TSnapshot | Promise<TSnapshot>;
  apply(snapshot: TSnapshot, attempt: number, signal: AbortSignal): PatchLifecycleApplyOutput | Promise<PatchLifecycleApplyOutput>;
  rescan(attempt: number, signal: AbortSignal): ScanResult | Promise<ScanResult>;
  rollback(snapshot: TSnapshot, signal: AbortSignal): ScanResult | Promise<ScanResult>;
  requiresHumanReview(diff: DiffResult): boolean;
}

function issue(code: string, message: string): PatchValidationIssue {
  return { code, message };
}

export function validatePatchLifecycleBounds(
  baseScan: ScanResult,
  patchSet: XrayPatchSet,
  source: PatchLifecycleSource,
  limits: PatchLifecycleLimits
): PatchValidationResult {
  const issues: PatchValidationIssue[] = [];
  if (!Number.isInteger(limits.maxAttempts) || limits.maxAttempts < 1) {
    issues.push(issue("INVALID_ATTEMPT_LIMIT", "maxAttempts must be a positive integer."));
  } else if (limits.maxAttempts !== 1) {
    issues.push(issue("ATTEMPT_LIMIT_UNSUPPORTED", "This release supports exactly one lifecycle attempt."));
  }
  if (!Number.isInteger(limits.maxPatches) || limits.maxPatches < 1) {
    issues.push(issue("INVALID_PATCH_LIMIT", "maxPatches must be a positive integer."));
  }
  if (!Number.isFinite(limits.maxSourceBytes) || limits.maxSourceBytes <= 0) {
    issues.push(issue("INVALID_SOURCE_SIZE_LIMIT", "maxSourceBytes must be positive."));
  }
  if (!Number.isFinite(limits.timeoutMs) || limits.timeoutMs <= 0) {
    issues.push(issue("INVALID_TIMEOUT", "timeoutMs must be positive."));
  }
  if (!Number.isFinite(limits.maxOutputExpansionRatio) || limits.maxOutputExpansionRatio < 1) {
    issues.push(issue("INVALID_EXPANSION_LIMIT", "maxOutputExpansionRatio must be at least 1."));
  }
  if (patchSet.patches.length > limits.maxPatches) {
    issues.push(issue("PATCH_COUNT_EXCEEDED", `Patch count ${patchSet.patches.length} exceeds ${limits.maxPatches}.`));
  }
  if (source.size > limits.maxSourceBytes) {
    issues.push(issue("SOURCE_SIZE_EXCEEDED", `Source size ${source.size} exceeds ${limits.maxSourceBytes}.`));
  }
  if (source.hash !== patchSet.targetHash || source.hash !== baseScan.targetHash) {
    issues.push(issue("SOURCE_HASH_MISMATCH", "The source hash does not match the scan and patch set."));
  }
  return { valid: issues.length === 0, issues };
}

async function timedStage<T>(
  operation: (signal: AbortSignal) => T | Promise<T>,
  timeoutMs: number,
  stage: string
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const failure = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort(new Error(`${stage} exceeded ${timeoutMs}ms.`));
      reject(controller.signal.reason);
    }, timeoutMs);
    timer.unref?.();
  });
  try {
    const work = Promise.resolve().then(() => operation(controller.signal));
    return await Promise.race([work, failure]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

function rejected<TSnapshot extends PatchSnapshot>(validation: PatchValidationResult): PatchLifecycleResult<TSnapshot> {
  return {
    schemaVersion: "1.0.0",
    status: "rejected",
    state: "validate",
    attempts: 0,
    validation,
    reason: "Lifecycle validation failed; no patch was applied."
  };
}

export async function runPatchLifecycle<TSnapshot extends PatchSnapshot>(
  adapter: PatchLifecycleAdapter<TSnapshot>
): Promise<PatchLifecycleResult<TSnapshot>> {
  const limits = { ...DEFAULT_PATCH_LIFECYCLE_LIMITS, ...adapter.limits };
  const boundsValidation = validatePatchLifecycleBounds(
    adapter.baseScan,
    adapter.patchSet,
    adapter.source,
    limits
  );
  if (!boundsValidation.valid) {
    return rejected(boundsValidation);
  }

  let validation: PatchValidationResult;
  try {
    validation = await timedStage(adapter.validate, limits.timeoutMs, "validation");
  } catch (error: unknown) {
    return {
      schemaVersion: "1.0.0",
      status: "failed",
      state: "validate",
      attempts: 0,
      validation: { valid: false, issues: [issue("VALIDATION_FAILED", error instanceof Error ? error.message : String(error))] },
      reason: "Lifecycle validation did not complete."
    };
  }
  if (!validation.valid) {
    return rejected(validation);
  }

  let snapshot: TSnapshot | undefined;
  let applyStarted = false;
  let attempts = 0;
  try {
    snapshot = await timedStage(adapter.snapshot, limits.timeoutMs, "snapshot");
    if (snapshot.hash !== adapter.source.hash || snapshot.size !== adapter.source.size) {
      return {
        schemaVersion: "1.0.0",
        status: "failed",
        state: "snapshot",
        attempts,
        validation,
        snapshot,
        reason: "The snapshot hash or size does not match the source artifact."
      };
    }

    attempts = 1;
    applyStarted = true;
    const applied = await timedStage(
      (signal) => adapter.apply(snapshot!, attempts, signal),
      limits.timeoutMs,
      "apply"
    );
    const maximumSize = Math.floor(adapter.source.size * limits.maxOutputExpansionRatio);
    if (applied.size > maximumSize) {
      throw new Error(`Patch output expansion ${applied.size} exceeded the ${maximumSize}-byte limit.`);
    }

    const verificationScan = await timedStage(
      (signal) => adapter.rescan(attempts, signal),
      limits.timeoutMs,
      "rescan"
    );
    if (verificationScan.targetHash !== applied.hash) {
      throw new Error("The verification scan hash does not match the applied artifact.");
    }
    const diff = diffScanResults(adapter.baseScan, verificationScan);
    if (diff.rollbackRecommended) {
      const restoredScan = await timedStage(
        (signal) => adapter.rollback(snapshot!, signal),
        limits.timeoutMs,
        "rollback"
      );
      if (restoredScan.targetHash !== snapshot.hash) {
        throw new Error("Rollback did not restore the snapshot hash.");
      }
      return {
        schemaVersion: "1.0.0",
        status: "rolled_back",
        state: "rollback",
        attempts,
        validation,
        snapshot,
        diff,
        verificationScan: restoredScan,
        reason: diff.reason
      };
    }
    if (adapter.requiresHumanReview(diff)) {
      return {
        schemaVersion: "1.0.0",
        status: "human_review",
        state: "human_review",
        attempts,
        validation,
        snapshot,
        diff,
        verificationScan,
        reason: "The patch passed automated gates and requires human review."
      };
    }
    return {
      schemaVersion: "1.0.0",
      status: "applied",
      state: "converge",
      attempts,
      validation,
      snapshot,
      diff,
      verificationScan,
      reason: "The patch passed validation, rescan, and diff gates."
    };
  } catch (error: unknown) {
    if (snapshot && applyStarted) {
      try {
        const restoredScan = await timedStage(
          (signal) => adapter.rollback(snapshot!, signal),
          limits.timeoutMs,
          "rollback"
        );
        if (restoredScan.targetHash !== snapshot.hash) {
          return {
            schemaVersion: "1.0.0",
            status: "failed",
            state: "failed",
            attempts,
            validation,
            snapshot,
            verificationScan: restoredScan,
            reason: "Rollback changed the artifact but did not restore the snapshot hash."
          };
        }
        return {
          schemaVersion: "1.0.0",
          status: "rolled_back",
          state: "rollback",
          attempts,
          validation,
          snapshot,
          verificationScan: restoredScan,
          reason: `The lifecycle rolled back after failure: ${error instanceof Error ? error.message : String(error)}`
        };
      } catch (rollbackError: unknown) {
        return {
          schemaVersion: "1.0.0",
          status: "failed",
          state: "failed",
          attempts,
          validation,
          snapshot,
          reason: `${error instanceof Error ? error.message : String(error)} Rollback also failed: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`
        };
      }
    }
    return {
      schemaVersion: "1.0.0",
      status: "failed",
      state: snapshot ? "apply" : "snapshot",
      attempts,
      validation,
      snapshot,
      reason: error instanceof Error ? error.message : String(error)
    };
  }
}
