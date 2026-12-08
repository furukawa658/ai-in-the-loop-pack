import { isMap, isPair, isSeq, parseDocument, type Document, type Node, type Pair } from "yaml";
import type { ParsedOpenApi, TextRange } from "./types.js";

function offsetRange(node: Node | Pair | null | undefined): TextRange | null {
  if (!node) return null;
  if (isPair(node)) {
    const keyRange = isPair(node) ? (node.key as Node | undefined)?.range : undefined;
    const valueRange = (node.value as Node | undefined)?.range;
    return {
      start: keyRange?.[0] ?? valueRange?.[0] ?? 0,
      end: valueRange?.[1] ?? keyRange?.[1] ?? 0
    };
  }
  return node.range ? { start: node.range[0], end: node.range[1] } : null;
}

function createLineStarts(source: string): number[] {
  const starts = [0];
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === "\n") starts.push(index + 1);
  }
  return starts;
}

function positionAt(lineStarts: number[], offset: number, sourceLength: number): { line: number; column: number } {
  const safeOffset = Math.max(0, Math.min(offset, sourceLength));
  let low = 0;
  let high = lineStarts.length - 1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    if ((lineStarts[middle] ?? 0) <= safeOffset) low = middle + 1;
    else high = middle - 1;
  }
  const line = Math.max(0, high);
  return { line: line + 1, column: safeOffset - (lineStarts[line] ?? 0) + 1 };
}

export function parseOpenApi(filePath: string, source: string): ParsedOpenApi {
  const document = parseDocument(source, { keepSourceTokens: true, prettyErrors: true }) as Document.Parsed;
  if (document.errors.length > 0) {
    const first = document.errors[0];
    throw new Error(first?.message ?? "OpenAPI document could not be parsed.");
  }
  const value = document.toJS();
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("OpenAPI document root must be an object.");
  }
  const root = value as Record<string, unknown>;
  const lineStarts = createLineStarts(source);

  const findNode = (path: Array<string | number>): Node | Pair | null => {
    let current: unknown = document.contents;
    for (const segment of path) {
      if (isMap(current) && typeof segment === "string") {
        current = current.get(segment, true);
      } else if (isSeq(current) && typeof segment === "number") {
        current = current.items[segment];
      } else {
        return null;
      }
    }
    return (current as Node | Pair | null) ?? null;
  };

  const findPair = (path: string[]): Pair | null => {
    if (path.length === 0) return null;
    const parent = findNode(path.slice(0, -1));
    if (!isMap(parent)) return null;
    const target = path.at(-1);
    return parent.items.find((pair) => {
      if (!pair) return false;
      const key = pair.key as Node & { value?: unknown };
      return String(key.value ?? key.toJSON?.() ?? "") === target;
    }) ?? null;
  };

  const range = (node: Node | Pair | null | undefined): TextRange => offsetRange(node) ?? { start: 0, end: 0 };
  const location = (node: Node | Pair | null | undefined) => {
    const resolved = range(node);
    const start = positionAt(lineStarts, resolved.start, source.length);
    const end = positionAt(lineStarts, resolved.end, source.length);
    return { ...start, endLine: end.line, endColumn: end.column };
  };

  return { filePath, source, root, contents: document.contents, findNode, findPair, range, location };
}
