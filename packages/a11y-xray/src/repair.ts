import { chmod, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import type { DiffResult } from "@ai-in-the-loop/xray-core";
import { diffReports, sha256, type A11yReport } from "./report.js";
import { parseHtml, readHtml, scanSource, type A11yScanOptions } from "./scanner.js";

export interface A11yRepairOptions extends A11yScanOptions {
  lang?: string;
  dryRun?: boolean;
  expectedHash?: string;
}

export interface A11yRepairResult {
  status: "applied" | "preview" | "no_change" | "rejected";
  reason: string;
  actions: string[];
  before: A11yReport;
  after: A11yReport;
  diff?: DiffResult;
}

interface Edit {
  start: number;
  end: number;
  text: string;
  action: string;
}

const LANGUAGE_TAG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

function zoomableViewport(content: string): { content: string; restricted: boolean } {
  const parts = content.split(/[,;]/).map((part) => part.trim()).filter(Boolean);
  const kept = parts.filter((part) => {
    const [name = "", value = ""] = part.split("=").map((item) => item.trim().toLowerCase());
    if (name === "user-scalable") return !(value === "no" || Math.abs(Number(value)) < 1);
    // WCAG needs 200% zoom; "yes" is read by browsers as a scale of 1.
    if (name === "maximum-scale") return !(value === "yes" || (value !== "" && Number(value) >= 0 && Number(value) < 2));
    return true;
  });
  return { content: kept.join(", "), restricted: kept.length !== parts.length };
}

function planEdits(source: string, options: A11yRepairOptions): Edit[] {
  const body = source.replace(/^\uFEFF/, "");
  const offset = source.length - body.length;
  const dom = parseHtml(body);
  const edits: Edit[] = [];
  try {
    const document = dom.window.document;
    for (const meta of Array.from(document.querySelectorAll("meta[name='viewport' i][content]"))) {
      const { content: next, restricted } = zoomableViewport(meta.getAttribute("content") ?? "");
      const location = (dom.nodeLocation(meta) as { attrs?: Record<string, { startOffset: number; endOffset: number }> } | null | undefined)?.attrs?.content;
      if (!restricted || !location) continue;
      const raw = body.slice(location.startOffset, location.endOffset);
      if (!/^content\s*=/i.test(raw) || /[&"<>]/.test(next)) continue;
      edits.push({ start: location.startOffset + offset, end: location.endOffset + offset, text: `content="${next}"`, action: "Removed viewport zoom restriction." });
    }
    const root = dom.nodeLocation(document.documentElement);
    if (options.lang && root && !document.documentElement.getAttribute("lang") && !document.documentElement.hasAttribute("lang")) {
      if (/^<html(?=[\s/>])/i.test(body.slice(root.startOffset, root.startOffset + 6))) {
        const position = root.startOffset + 5 + offset;
        edits.push({ start: position, end: position, text: ` lang="${options.lang}"`, action: `Added lang="${options.lang}" to <html>.` });
      }
    }
  } finally {
    dom.window.close();
  }
  return edits.sort((left, right) => right.start - left.start);
}

export async function repairHtml(filePath: string, options: A11yRepairOptions = {}): Promise<A11yRepairResult> {
  if (options.lang !== undefined && !LANGUAGE_TAG.test(options.lang)) throw new Error("A11YX_INVALID_LANG: lang must be a BCP 47 language tag such as ja or en-US.");
  const file = await readHtml(filePath, options.maxBytes);
  const hash = sha256(file.bytes);
  if (options.expectedHash && options.expectedHash !== hash) throw new Error("A11YX_STALE_SOURCE: the file changed since the referenced scan. Scan again.");
  const before = await scanSource(file.source, file.path, hash, options);
  const edits = planEdits(file.source, options);
  if (edits.length === 0) return { status: "no_change", reason: "No eligible deterministic repair.", actions: [], before, after: before };

  const next = edits.reduce((text, edit) => text.slice(0, edit.start) + edit.text + text.slice(edit.end), file.source);
  const after = await scanSource(next, file.path, sha256(next), options);
  const diff = diffReports(before, after);
  const actions = edits.map((edit) => edit.action).reverse();
  if (diff.rollbackRecommended || diff.regressed.length > 0 || diff.resolved.length === 0) {
    return { status: "rejected", reason: "The repair did not resolve a finding without introducing new ones; the file was not changed.", actions, before, after: before, diff };
  }
  if (options.dryRun) return { status: "preview", reason: "Dry run; the file was not changed.", actions, before, after, diff };

  if (sha256((await readHtml(file.path, options.maxBytes)).bytes) !== hash) throw new Error("A11YX_STALE_SOURCE: the file changed during repair. Scan again.");
  // Replace the link target, not the link, and keep its permissions.
  const destination = await realpath(file.path);
  const info = await stat(destination);
  if (info.nlink > 1) throw new Error("A11YX_LINKED_FILE: the file has hard links; replacing it would split them.");
  const temporary = `${destination}.a11yx-${process.pid}-${Date.now()}.tmp`;
  try {
    await writeFile(temporary, next, { encoding: "utf8", flag: "wx" });
    await chmod(temporary, info.mode);
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
  return { status: "applied", reason: "Repair passed rescan and diff gates.", actions, before, after, diff };
}
