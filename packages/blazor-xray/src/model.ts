export type BlazorSeverity = "error" | "warning" | "info";

export interface BlazorSourceEdit {
  start: number;
  end: number;
  replacement: string;
  description: string;
}

export interface BlazorFinding {
  code: string;
  severity: BlazorSeverity;
  offset: number;
  endOffset: number;
  message: string;
  remediationHint: string;
  evidence?: Record<string, string | number | boolean | null>;
  edit?: BlazorSourceEdit;
  autoFixable?: boolean;
}

export interface BlazorDirective {
  name: string;
  value: string;
  offset: number;
  endOffset: number;
  line: number;
}

export interface BlazorMarkupElement {
  tagName: string;
  attributes: Record<string, { value: string; offset: number }>;
  offset: number;
  endOffset: number;
}

export interface BlazorCodeBlock {
  content: string;
  startOffset: number;
  endOffset: number;
  headerStartOffset: number;
}

export interface BlazorParsedFile {
  filePath: string;
  source: string;
  directives: BlazorDirective[];
  codeBlocks: BlazorCodeBlock[];
  routes: string[];
  renderMode: string | null;
  injects: Array<{ type: string; name: string; line: number }>;
  implementsList: string[];
  markupElements: BlazorMarkupElement[];
  childComponents: string[];
  cascadingValues: string[];
  cascadingParameters: string[];
  parameters: Array<{ name: string; type: string; constraint: string | null; line: number; offset: number }>;
  codeBehindPath?: string;
  codeBehindSource?: string;
}

export interface BlazorScanOptions {
  maxBytes?: number;
  maxFiles?: number;
  defaultRenderMode?: "InteractiveServer" | "InteractiveWebAssembly" | "InteractiveAuto";
}

export interface BlazorGraphNode {
  id: string;
  filePath: string;
  name: string;
  routes: string[];
  renderMode: string | null;
  injects: string[];
  implements: string[];
  children: string[];
  cascadingValues: string[];
  cascadingParameters: string[];
}

export interface BlazorGraph {
  schemaVersion: "1.0.0";
  rootPath: string;
  nodes: BlazorGraphNode[];
  edges: Array<{ from: string; to: string; kind: "component" | "cascade" }>;
}

export interface BlazorImpactResult {
  schemaVersion: "1.0.0";
  target: string;
  directParents: string[];
  affectedComponents: string[];
  affectedRoutes: string[];
}

export interface BlazorRepairResult {
  before: import("@ai-in-the-loop/xray-core").ScanResult;
  after: import("@ai-in-the-loop/xray-core").ScanResult;
  modified: boolean;
  actions: string[];
  rounds: number;
  guard: {
    allowed: boolean;
    violations: string[];
    beforeErrors: number;
    afterErrors: number;
  };
}
