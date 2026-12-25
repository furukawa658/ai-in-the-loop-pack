import { diffUiScans, type UiScanDiff } from "./diff.js";
import type { UiScanDto } from "./types.js";

function markdownCell(value: string): string {
  return value.replace(/\|/gu, "\\|").replace(/\r?\n/gu, " ");
}

export function formatUiSnapshotMarkdown(scan: UiScanDto): string {
  const lines = [
    `# UI Snapshot: ${scan.window_title}`,
    "",
    `- Elements: ${scan.elements.length}`,
    `- Window: ${scan.window_rect.x}, ${scan.window_rect.y}, ${scan.window_rect.w} x ${scan.window_rect.h}`,
    "",
    "| ID | Role | Name | Value | Bounds | Enabled | Focused | Source |",
    "| ---: | --- | --- | --- | --- | :---: | :---: | --- |"
  ];
  for (const element of scan.elements) {
    lines.push(`| ${element.id} | ${markdownCell(element.role)} | ${markdownCell(element.name)} | ${markdownCell(element.value ?? "")} | ${element.rect.x}, ${element.rect.y}, ${element.rect.w} x ${element.rect.h} | ${element.enabled ? "yes" : "no"} | ${element.focused ? "yes" : "no"} | ${element.source} |`);
  }
  return lines.join("\n");
}

export function compareUiSnapshots(previous: UiScanDto, current: UiScanDto): UiScanDiff {
  return diffUiScans(previous, current);
}
