import type { UiScanDto, UiScanOptions } from "./types.js";

function contains(value: string, expected: string | undefined): boolean {
  return expected === undefined || value.toLocaleLowerCase().includes(expected.toLocaleLowerCase());
}

export function scanMatches(scan: UiScanDto, options: UiScanOptions): boolean {
  if (!options.waitForRole && !options.waitForName) return true;
  return scan.elements.some((element) =>
    contains(element.role, options.waitForRole) && contains(element.name, options.waitForName)
  );
}

export function filterUiScan(scan: UiScanDto, options: UiScanOptions): UiScanDto {
  const elements = scan.elements.filter((element) =>
    contains(element.role, options.roleContains) && contains(element.name, options.nameContains)
  );
  return {
    ...scan,
    elements: options.maxElements === undefined ? elements : elements.slice(0, Math.max(0, options.maxElements))
  };
}
