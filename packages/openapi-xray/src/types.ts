import type { Node, Pair } from "yaml";
import type { XrayAnomaly } from "@ai-in-the-loop/xray-core";

export interface TextRange {
  start: number;
  end: number;
}

export interface OpenApiTextEdit {
  start: number;
  end: number;
  newText: string;
  description: string;
}

export interface OpenApiIssue {
  anomaly: XrayAnomaly;
  fix?: OpenApiTextEdit;
  path: string[];
}

export interface ParsedOpenApi {
  filePath: string;
  source: string;
  root: Record<string, unknown>;
  contents: Node | null;
  findNode(path: Array<string | number>): Node | Pair | null;
  findPair(path: string[]): Pair | null;
  range(node: Node | Pair | null | undefined): TextRange;
  location(node: Node | Pair | null | undefined): XrayAnomaly["location"];
}

export interface OpenApiScanOptions {
  maxBytes?: number;
  maxFiles?: number;
}

export interface OpenApiScanInternals {
  issues: OpenApiIssue[];
  source: string;
}

export const HTTP_METHODS = new Set(["get", "put", "post", "delete", "options", "head", "patch", "trace"]);
