export interface JavaFieldSummary {
  name: string;
  type: string;
  modifiers: string[];
  annotations: string[];
  line: number;
  startOffset: number;
}

export interface JavaMethodSummary {
  name: string;
  returnType: string;
  modifiers: string[];
  annotations: string[];
  parameters: Array<{ name: string; type: string; annotations: string[] }>;
  line: number;
  startOffset: number;
  endOffset: number;
}

export interface JavaClassSummary {
  name: string;
  packageName: string;
  stereotype: string;
  annotations: string[];
  fields: JavaFieldSummary[];
  methods: JavaMethodSummary[];
  imports: string[];
  line: number;
}

export interface JavaStructureSnapshot {
  filePath: string;
  packageName: string;
  imports: string[];
  classes: JavaClassSummary[];
  lineCount: number;
}

export interface JavaTextEdit {
  startOffset: number;
  endOffset: number;
  replacement: string;
  description: string;
  anomalyId: string;
}
