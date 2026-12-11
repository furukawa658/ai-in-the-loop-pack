import type { BlazorParsedFile } from "./model.js";

export function lineAndColumn(source: string, offset: number): { line: number; column: number } {
  const prefix = source.slice(0, Math.max(0, Math.min(offset, source.length)));
  const lines = prefix.split("\n");
  return { line: lines.length, column: (lines.at(-1)?.length ?? 0) + 1 };
}

export function maskCommentsAndLiterals(source: string): string {
  const chars = source.split("");
  const mask = (start: number, end: number) => {
    for (let index = start; index < end; index += 1) {
      if (chars[index] !== "\n" && chars[index] !== "\r") chars[index] = " ";
    }
  };
  let index = 0;
  while (index < source.length) {
    if (source.startsWith("//", index)) {
      const start = index;
      while (index < source.length && source[index] !== "\n") index += 1;
      mask(start, index);
      continue;
    }
    if (source.startsWith("/*", index)) {
      const start = index;
      index += 2;
      while (index < source.length && !source.startsWith("*/", index)) index += 1;
      index = Math.min(source.length, index + 2);
      mask(start, index);
      continue;
    }
    const verbatim = source.startsWith('@"', index) || source.startsWith('$@"', index) || source.startsWith('@$"', index);
    const interpolated = source.startsWith('$"', index);
    if (source[index] === '"' || verbatim || interpolated) {
      const start = index;
      const prefixLength = verbatim && (source.startsWith('$@"', index) || source.startsWith('@$"', index)) ? 2 : verbatim || interpolated ? 1 : 0;
      index += prefixLength + 1;
      while (index < source.length) {
        if (verbatim && source[index] === '"') {
          if (source[index + 1] === '"') { index += 2; continue; }
          index += 1;
          break;
        }
        if (!verbatim && source[index] === "\\") { index += 2; continue; }
        if (source[index] === '"') { index += 1; break; }
        index += 1;
      }
      mask(start, index);
      continue;
    }
    if (source[index] === "'") {
      const start = index;
      index += 1;
      while (index < source.length) {
        if (source[index] === "\\") { index += 2; continue; }
        if (source[index] === "'") { index += 1; break; }
        index += 1;
      }
      mask(start, index);
      continue;
    }
    index += 1;
  }
  return chars.join("");
}

export function findMatchingBrace(source: string, openBrace: number): number {
  const masked = maskCommentsAndLiterals(source);
  let depth = 1;
  for (let index = openBrace + 1; index < masked.length; index += 1) {
    if (masked[index] === "{") depth += 1;
    else if (masked[index] === "}") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return source.length;
}

function parseParameters(source: string): BlazorParsedFile["parameters"] {
  const parameters: BlazorParsedFile["parameters"] = [];
  const regex = /\[Parameter\](?:\s*\[[^\]]+\])*\s*(?:public|private|protected|internal)?\s*([A-Za-z0-9_<>,?.\[\]]+)\s+([A-Za-z0-9_]+)\s*\{\s*(?:get;)?\s*(?:set;)?\s*\}/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(source)) !== null) {
    parameters.push({
      type: match[1] ?? "",
      name: match[2] ?? "",
      constraint: /\bint\??$/.test(match[1] ?? "") ? "int" : /\bGuid\??$/.test(match[1] ?? "") ? "guid" : null,
      line: lineAndColumn(source, match.index).line,
      offset: match.index
    });
  }
  return parameters;
}

export function parseRazorFile(filePath: string, source: string, codeBehindPath?: string, codeBehindSource?: string): BlazorParsedFile {
  const codeBlocks: BlazorParsedFile["codeBlocks"] = [];
  const codeHeader = /@code\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = codeHeader.exec(source)) !== null) {
    const openBrace = match.index + match[0].lastIndexOf("{");
    const end = findMatchingBrace(source, openBrace);
    codeBlocks.push({
      content: source.slice(openBrace + 1, Math.max(openBrace + 1, end - 1)),
      startOffset: openBrace + 1,
      endOffset: Math.max(openBrace + 1, end - 1),
      headerStartOffset: match.index
    });
    codeHeader.lastIndex = Math.max(codeHeader.lastIndex, end);
  }

  const combinedCode = `${codeBlocks.map((block) => block.content).join("\n")}\n${codeBehindSource ?? ""}`;
  const directives: BlazorParsedFile["directives"] = [];
  const routes: string[] = [];
  const injects: BlazorParsedFile["injects"] = [];
  const implementsList: string[] = [];
  let renderMode: string | null = null;
  const directive = /^[ \t]*@(page|rendermode|inject|implements|using)\s+(.+?)\s*$/gm;
  while ((match = directive.exec(source)) !== null) {
    if (codeBlocks.some((block) => match!.index >= block.headerStartOffset && match!.index < block.endOffset)) continue;
    const name = match[1] ?? "";
    const value = (match[2] ?? "").replace(/;$/, "").trim();
    directives.push({ name, value, offset: match.index, endOffset: match.index + match[0].length, line: lineAndColumn(source, match.index).line });
    if (name === "page") {
      const route = /^"([^"]+)"/.exec(value)?.[1];
      if (route) routes.push(route);
    } else if (name === "rendermode") {
      renderMode = value;
    } else if (name === "inject") {
      const parts = value.split(/\s+/);
      if (parts.length >= 2) injects.push({ type: parts.slice(0, -1).join(" "), name: parts.at(-1) ?? "", line: lineAndColumn(source, match.index).line });
    } else if (name === "implements") {
      implementsList.push(value);
    }
  }

  const markupElements: BlazorParsedFile["markupElements"] = [];
  const childComponents = new Set<string>();
  const tag = /<([A-Z][A-Za-z0-9._-]*)(\s+(?:[^>"']|"[^"]*"|'[^']*')*)?\s*\/?>/g;
  while ((match = tag.exec(source)) !== null) {
    if (codeBlocks.some((block) => match!.index >= block.headerStartOffset && match!.index < block.endOffset)) continue;
    const attributes: Record<string, { value: string; offset: number }> = {};
    const rawAttributes = match[2] ?? "";
    const attribute = /([@A-Za-z][A-Za-z0-9:_-]*)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/g;
    let attributeMatch: RegExpExecArray | null;
    while ((attributeMatch = attribute.exec(rawAttributes)) !== null) {
      attributes[attributeMatch[1] ?? ""] = {
        value: attributeMatch[2] ?? "",
        offset: match.index + (match[0].indexOf(rawAttributes) >= 0 ? match[0].indexOf(rawAttributes) : 0) + attributeMatch.index
      };
    }
    const tagName = match[1] ?? "";
    markupElements.push({ tagName, attributes, offset: match.index, endOffset: match.index + match[0].length });
    childComponents.add(tagName);
  }

  const cascadingValues = [...source.matchAll(/<CascadingValue[^>]*\bValue\s*=\s*"([^"]+)"/g)].map((item) => item[1] ?? "");
  const cascadingParameters = [...combinedCode.matchAll(/\[CascadingParameter(?:\s*\([^)]*\))?\]\s*(?:public|private|protected|internal)?\s*[A-Za-z0-9_<>,?.\[\]]+\s+([A-Za-z0-9_]+)/g)].map((item) => item[1] ?? "");

  return {
    filePath,
    source,
    directives,
    codeBlocks,
    routes,
    renderMode,
    injects,
    implementsList,
    markupElements,
    childComponents: [...childComponents],
    cascadingValues,
    cascadingParameters,
    parameters: parseParameters(combinedCode),
    codeBehindPath,
    codeBehindSource
  };
}
