import type { UiElementDto, UiScanDto } from "./types.js";

export interface UiScanDiff {
  windowChanged: boolean;
  added: UiElementDto[];
  removed: UiElementDto[];
  modified: Array<{ element: UiElementDto; reason: string }>;
  unchangedCount: number;
}

export function diffUiScans(previous: UiScanDto, current: UiScanDto): UiScanDiff {
  const previousByFingerprint = new Map(previous.elements.map((element) => [element.fp, element]));
  const currentByFingerprint = new Map(current.elements.map((element) => [element.fp, element]));
  const added: UiElementDto[] = [];
  const modified: Array<{ element: UiElementDto; reason: string }> = [];
  let unchangedCount = 0;

  for (const element of current.elements) {
    const before = previousByFingerprint.get(element.fp);
    if (!before) {
      added.push(element);
      continue;
    }
    const changes: string[] = [];
    if ((before.value ?? "") !== (element.value ?? "")) {
      changes.push(`val: "${before.value ?? ""}" -> "${element.value ?? ""}"`);
    }
    if (before.enabled !== element.enabled) {
      changes.push(`enabled: ${before.enabled} -> ${element.enabled}`);
    }
    if (!before.focused && element.focused) changes.push("focused");
    if (changes.length === 0) unchangedCount += 1;
    else modified.push({ element, reason: changes.join(", ") });
  }

  return {
    windowChanged: previous.window_title !== current.window_title,
    added,
    removed: previous.elements.filter((element) => !currentByFingerprint.has(element.fp)),
    modified,
    unchangedCount
  };
}

function compactLine(element: UiElementDto): string {
  const flags = [
    !element.enabled ? "disabled" : "",
    element.focused ? "focused" : "",
    element.source === "ocr" ? "ocr" : ""
  ].filter(Boolean);
  const value = element.value !== undefined ? ` val="${element.value.replace(/\n/g, " ")}"` : "";
  const flagText = flags.length > 0 ? ` [${flags.join(",")}]` : "";
  return `[${element.id}] ${element.role} "${element.name.replace(/\n/g, " ")}" (${element.rect.x},${element.rect.y},${element.rect.w},${element.rect.h})${value}${flagText}`;
}

export function formatUiDiff(previous: UiScanDto, current: UiScanDto, prefix = "# UI-X-RAY"): string {
  const diff = diffUiScans(previous, current);
  if (diff.windowChanged) return `${prefix}\n# Window switched\n${formatUiScan(current)}`;
  const lines = [
    prefix,
    `# UI Diff (${diff.unchangedCount} unchanged, +${diff.added.length} added, ~${diff.modified.length} modified, -${diff.removed.length} removed) [${current.elapsed_ms}ms]`
  ];
  for (const element of diff.added) lines.push(`+ ${compactLine(element)}`);
  for (const { element, reason } of diff.modified) lines.push(`~ ${compactLine(element)} (${reason})`);
  for (const element of diff.removed) lines.push(`- [${element.id}] ${element.role} "${element.name}"`);
  if (diff.added.length === 0 && diff.removed.length === 0 && diff.modified.length === 0) {
    lines[1] = `# No UI change detected (${diff.unchangedCount} elements unchanged) [${current.elapsed_ms}ms]`;
  }
  return lines.join("\n");
}

export function formatUiScan(scan: UiScanDto): string {
  const lines = [
    `# Window: "${scan.window_title}" (${scan.window_rect.x},${scan.window_rect.y},${scan.window_rect.w},${scan.window_rect.h}) [${scan.elapsed_ms}ms]`,
    ...scan.elements.map(compactLine)
  ];
  return lines.join("\n");
}
