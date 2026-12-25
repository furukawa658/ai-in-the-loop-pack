export type ImpactStage = "openapi" | "zod" | "typescript" | "ui" | "a11y";
export type ImpactStatus = "matched" | "no_target" | "unmatchable";
export type ImpactCertainty = "confirmed" | "candidate";
export type ContractChangeKind =
  | "schema_added" | "schema_removed" | "property_added" | "property_removed"
  | "type" | "required" | "nullable" | "enum";

export interface ImpactSpan {
  file: string;
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
}

export interface FieldShape {
  type: string;
  required: boolean;
  nullable: boolean;
  enum?: string[];
  format?: string;
  ref?: string;
}

export interface ContractChange {
  id: string;
  kind: ContractChangeKind;
  schema: string;
  aliases?: string[];
  // Schemas that contain this property through $ref, with the full path there.
  usedBy?: Array<{ schema: string; property: string }>;
  property?: string;
  before?: FieldShape;
  after?: FieldShape;
  pointer: string;
  span: ImpactSpan;
  recursive?: boolean;
}

export interface Unresolved {
  reason: string;
  span?: ImpactSpan;
}

export interface StageResult<T> {
  status: ImpactStatus;
  targets: T[];
  unresolved: Unresolved[];
}

export interface FormControl {
  file: string;
  line: number;
  column: number;
  field?: string;
  dynamic?: string;
  tag: string;
  inputType?: string;
  required: boolean;
  requiredIndicator: boolean;
  label?: string;
  errorAssociation: string[];
  options?: string[];
  dynamicOptions?: boolean;
  hidden: boolean;
  disabled: boolean;
  selector: string;
}

// "no_target" is only claimed when nothing was left undecided.
export function stageResult<T>(targets: T[], unresolved: Unresolved[] = []): StageResult<T> {
  const status: ImpactStatus = targets.length > 0 ? "matched" : unresolved.length > 0 ? "unmatchable" : "no_target";
  return { status, targets, unresolved };
}
