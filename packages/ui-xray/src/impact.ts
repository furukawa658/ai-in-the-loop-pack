import type { FormControl } from "@ai-in-the-loop/xray-core";
import type { UiScanDto } from "./types.js";

export type ScreenState = "observed" | "not_observed" | "ambiguous" | "unverified";

export interface ScreenObservation {
  state: ScreenState;
  window?: string;
  elements: Array<{ fp: string; role: string; name: string; enabled: boolean }>;
  reason: string;
}

function roles(control: FormControl): Set<string> {
  if (control.tag === "select") return new Set(["Select"]);
  if (control.inputType === "checkbox") return new Set(["Checkbox", "Switch"]);
  if (control.inputType === "radio") return new Set(["Radio"]);
  if (control.inputType === "range") return new Set(["Slider"]);
  return new Set(["Input", "Select"]);
}

const clean = (value: string): string => value.replace(/\s+/g, " ").trim();

// Reads an existing UI-X-RAY scan; it never connects to or operates a running screen.
export function observeControl(control: FormControl, scan: UiScanDto | undefined): ScreenObservation {
  if (!scan) return { state: "unverified", elements: [], reason: "no UI-X-RAY scan supplied; code candidate only" };
  const label = clean(control.label ?? "");
  if (!label) return { state: "unverified", window: scan.window_title, elements: [], reason: "the control has no static accessible name to compare" };
  const allowed = roles(control);
  const elements = scan.elements
    .filter((item) => allowed.has(item.role) && clean(item.name) === label)
    .map(({ fp, role, name, enabled }) => ({ fp, role, name, enabled }));
  const state: ScreenState = elements.length === 1 ? "observed" : elements.length > 1 ? "ambiguous" : "not_observed";
  const reason = state === "observed" ? "role and accessible name match; screen identity is not proven"
    : state === "ambiguous" ? "several elements share the role and accessible name"
    : "no element with the same role and accessible name in this scan";
  return { state, window: scan.window_title, elements, reason };
}
