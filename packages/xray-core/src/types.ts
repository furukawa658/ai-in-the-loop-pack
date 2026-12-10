export type XraySeverity = "error" | "warning" | "info";
export type XrayReviewDisposition = "automatic" | "ai_review" | "human_review";

export interface NormalizedBox {
  x: number;
  y: number;
  w: number;
  h: number;
  right?: number;
  bottom?: number;
}

export interface ArtifactShape {
  id: string;
  name: string;
  kind: "text" | "shape" | "group" | "image" | "other";
  unitIndex: number;
  box: NormalizedBox;
  text?: string;
  groupPath?: string[];
  metrics?: Record<string, number | string | boolean | null>;
}

export interface ArtifactUnit {
  index: number;
  name: string;
  hidden: boolean;
  sourcePath: string;
  shapes: ArtifactShape[];
  metrics?: Record<string, number | string | boolean | null>;
}

export interface XrayPatch {
  id: string;
  signature: string;
  anomalyId: string;
  op: string;
  unitIndex: number;
  targetId: string;
  arguments: Record<string, unknown>;
  rationale: string;
}

export interface XrayPatchSet {
  schemaVersion: "1.0.0";
  targetPath: string;
  targetHash: string;
  patches: XrayPatch[];
}

export interface PatchValidationIssue {
  code: string;
  patchId?: string;
  message: string;
}

export interface PatchValidationResult {
  valid: boolean;
  issues: PatchValidationIssue[];
}

export type PatchLifecycleState =
  | "validate"
  | "snapshot"
  | "apply"
  | "rescan"
  | "diff"
  | "rollback"
  | "converge"
  | "human_review"
  | "failed";

export interface PatchLifecycleLimits {
  maxAttempts: number;
  maxPatches: number;
  maxSourceBytes: number;
  timeoutMs: number;
  maxOutputExpansionRatio: number;
}

export interface PatchSnapshot {
  path?: string;
  hash: string;
  size: number;
}

export interface PatchLifecycleResult<TSnapshot extends PatchSnapshot = PatchSnapshot> {
  schemaVersion: "1.0.0";
  status: "applied" | "rolled_back" | "rejected" | "failed" | "human_review";
  state: PatchLifecycleState;
  attempts: number;
  validation: PatchValidationResult;
  snapshot?: TSnapshot;
  diff?: DiffResult;
  verificationScan?: ScanResult;
  reason: string;
}

export type EvidenceValue = number | string | boolean | null | EvidenceValue[] | { [key: string]: EvidenceValue };

export interface SourceLocation {
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
}

export interface RemediationHint {
  strategy: string;
  targetField: string;
  exampleSnippet?: string;
}

export interface XrayReview {
  disposition: XrayReviewDisposition;
  reason: string;
}

export interface XrayAnomaly {
  id: string;
  code: string;
  severity: XraySeverity;
  unitIndex: number;
  targetIds: string[];
  message: string;
  evidence: Record<string, EvidenceValue>;
  region?: NormalizedBox;
  location?: SourceLocation;
  remediationHint?: string;
  remediation?: RemediationHint;
  review?: XrayReview;
  cwe?: string;
  suggestedPatches?: XrayPatch[];
}

export interface ScanResult {
  schemaVersion: "1.0.0";
  scanId: string;
  domain: string;
  provider: string;
  targetPath: string;
  targetHash: string;
  scannedAt: string;
  summary: {
    targetCount: number;
    errorCount: number;
    warningCount: number;
    infoCount: number;
  };
  canvas?: {
    width: number;
    height: number;
    aspectRatio: number;
  };
  units: ArtifactUnit[];
  anomalies: XrayAnomaly[];
}

export interface DiffResult {
  schemaVersion: "1.0.0";
  baseScanId: string;
  targetScanId: string;
  resolved: XrayAnomaly[];
  persisted: XrayAnomaly[];
  regressed: XrayAnomaly[];
  rollbackRecommended: boolean;
  reason: string;
}
