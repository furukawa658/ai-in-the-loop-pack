import type { UiDiagnostic, UiScanDto } from "./types.js";

const ERROR_PATTERN = /(エラー|失敗|必須項目|例外|exception|error|invalid)/iu;
const LABEL_REQUIRED_ROLES = new Set(["Button", "Input", "Select"]);

export function validateUiScan(scan: UiScanDto): UiDiagnostic[] {
  const diagnostics: UiDiagnostic[] = [];
  for (const element of scan.elements) {
    if (["Text", "OcrText", "StaticText"].includes(element.role) && ERROR_PATTERN.test(element.name)) {
      diagnostics.push({
        ruleId: "UI-001",
        severity: "error",
        message: `UI error text detected: [${element.id}] "${element.name}"`,
        location: `${element.rect.x},${element.rect.y}`,
        elementId: element.id
      });
    }
    if (LABEL_REQUIRED_ROLES.has(element.role) && !element.name.trim()) {
      diagnostics.push({
        ruleId: "UI-002",
        severity: "warning",
        message: `Interactive element has no accessible label: ${element.role} [${element.id}]`,
        location: `${element.rect.x},${element.rect.y}`,
        elementId: element.id
      });
    }
  }
  return diagnostics;
}
