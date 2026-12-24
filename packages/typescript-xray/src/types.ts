import type { ScanResult } from "@ai-in-the-loop/xray-core";

export interface ApiExport {
  package: string;
  entry: string;
  name: string;
  kind: string;
  signature: string;
}

export interface TextEdit {
  file: string;
  fileHash: string;
  start: number;
  end: number;
  replacement: string;
}

export interface TypescriptReport extends ScanResult {
  apiSurface: ApiExport[];
  limitations: string[];
}
