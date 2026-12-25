export interface UiRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type UiSource = "uia" | "ocr" | "cdp";

export interface UiWindowDto {
  mode: "uia" | "cdp";
  id?: string;
  title: string;
  url?: string;
  process?: string;
  rect?: UiRect;
  focused?: boolean;
}

export interface UiElementDto {
  id: number;
  fp: string;
  role: string;
  name: string;
  value?: string;
  rect: UiRect;
  enabled: boolean;
  focused: boolean;
  source: UiSource;
}

export interface UiScanDto {
  window_title: string;
  window_rect: UiRect;
  elapsed_ms: number;
  elements: UiElementDto[];
}

export interface UiScanOptions {
  mode?: "uia" | "cdp";
  windowTitle?: string;
  processName?: string;
  cdpEndpoint?: string;
  urlSubstr?: string;
  withSomImage?: boolean;
  roleContains?: string;
  nameContains?: string;
  maxElements?: number;
  waitForRole?: string;
  waitForName?: string;
  waitTimeoutMs?: number;
}

export type UiAction = "click" | "double_click" | "type" | "focus" | "key" | "select" | "scroll";

export interface UiDiagnostic {
  ruleId: "UI-001" | "UI-002";
  severity: "error" | "warning";
  message: string;
  location?: string;
  elementId: number;
}
