export type PythonSymbolKind = "class" | "function" | "method" | "async_function" | "async_method" | "constant";

export interface PythonSymbol {
  name: string;
  kind: PythonSymbolKind;
  signature: string;
  line: number;
  endLine: number;
  decorators: string[];
  parentClass?: string;
}

export interface PythonImport {
  module: string;
  names: string[];
  bindings: string[];
  line: number;
  isFunctionScoped: boolean;
  kind: "import" | "from";
}

export interface PythonCall {
  name: string;
  line: number;
  caller: string;
  start: number;
  end: number;
  isAsyncContext: boolean;
}

export interface PythonModuleInfo {
  filePath: string;
  relPath: string;
  moduleName: string;
  lineCount: number;
  imports: PythonImport[];
  symbols: PythonSymbol[];
  calls: PythonCall[];
  frameworks: string[];
  parseErrors: string[];
  asyncioImportOffset: number;
}

export interface PythonTextEdit {
  filePath: string;
  start: number;
  end: number;
  replacement: string;
  description: string;
}

export interface PythonScanIssue {
  ruleId: string;
  severity: "error" | "warning" | "info";
  file: string;
  line: number;
  column: number;
  message: string;
  evidence: Record<string, string | number | boolean | null>;
  repairable: boolean;
  edit?: PythonTextEdit;
  review: "automatic" | "ai_review" | "human_review";
}
