import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import axe from "axe-core";
import { JSDOM, VirtualConsole } from "jsdom";
import { auditInPage, type AuditOptions, type AuditOutput } from "./page.js";
import { buildReport, sha256, type A11yReport } from "./report.js";

export interface A11yScanOptions {
  bestPractice?: boolean;
  maxBytes?: number;
}

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const LAYOUT_RULES = ["color-contrast", "color-contrast-enhanced", "landmark-one-main", "link-in-text-block", "page-has-heading-one", "target-size", "scrollable-region-focusable"];

export async function readHtml(filePath: string, maxBytes = DEFAULT_MAX_BYTES): Promise<{ path: string; bytes: Buffer; source: string }> {
  const resolved = path.resolve(filePath);
  if (!/\.html?$/i.test(resolved)) throw new Error("A11YX_UNSUPPORTED_FILE: only .html and .htm files are supported.");
  const info = await stat(resolved);
  if (!info.isFile()) throw new Error("A11YX_UNSUPPORTED_FILE: target is not a file.");
  if (info.size > maxBytes) throw new Error(`A11YX_FILE_TOO_LARGE: ${info.size} bytes exceeds ${maxBytes}.`);
  const bytes = await readFile(resolved);
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error("A11YX_ENCODING: the file is not valid UTF-8.");
  }
  return { path: resolved, bytes, source };
}

export function parseHtml(source: string): JSDOM {
  // Page scripts never run and no subresource is loaded; only the injected engine is evaluated.
  return new JSDOM(source.replace(/^\uFEFF/, ""), { runScripts: "outside-only", includeNodeLocations: true, virtualConsole: new VirtualConsole() });
}

export async function scanSource(source: string, targetPath: string, targetHash: string, options: A11yScanOptions = {}): Promise<A11yReport> {
  const fragment = !/<html[\s>]|<!doctype/i.test(source);
  const auditOptions: AuditOptions = {
    bestPractice: options.bestPractice === true,
    disabledRules: fragment ? [...LAYOUT_RULES, "document-title", "html-has-lang"] : LAYOUT_RULES,
    preload: false
  };
  const dom = parseHtml(source);
  try {
    dom.window.eval(axe.source);
    const audit = JSON.parse(String(await dom.window.eval(`(${auditInPage.toString()})(${JSON.stringify(auditOptions)})`))) as AuditOutput;
    return buildReport({
      mode: "static",
      profile: `static;bestPractice=${auditOptions.bestPractice};fragment=${fragment}`,
      targetPath,
      targetHash,
      audit,
      boundaries: [
        "Static mode: page scripts, external stylesheets, layout, color contrast, and target size are not evaluated. Probe the rendered page for those.",
        ...(fragment ? ["HTML fragment: document title and language were not checked."] : [])
      ],
      locate: (selector) => {
        let element: Element | null = null;
        try { element = dom.window.document.querySelector(selector); } catch { return undefined; }
        const location = element ? dom.nodeLocation(element) : undefined;
        return location
          ? { line: location.startLine, column: location.startCol, endLine: location.endLine, endColumn: location.endCol }
          : undefined;
      }
    });
  } finally {
    dom.window.close();
  }
}

export async function scanHtml(filePath: string, options: A11yScanOptions = {}): Promise<A11yReport> {
  const file = await readHtml(filePath, options.maxBytes);
  return scanSource(file.source, file.path, sha256(file.bytes), options);
}
