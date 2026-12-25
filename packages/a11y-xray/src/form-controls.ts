import type { FormControl } from "@ai-in-the-loop/xray-core";
import { parseHtml, readHtml, scanSource } from "./scanner.js";
import { sha256 } from "./report.js";

export interface HtmlControl extends FormControl {
  findings: Array<{ id: string; code: string; severity: string }>;
}

const clean = (value: string | null | undefined): string => (value ?? "").replace(/\s+/g, " ").trim();

export async function extractHtmlControls(filePath: string, displayPath = filePath): Promise<{ controls: HtmlControl[]; boundaries: string[] }> {
  const file = await readHtml(filePath);
  const report = await scanSource(file.source, file.path, sha256(file.bytes));
  const dom = parseHtml(file.source);
  try {
    const document = dom.window.document;
    const findings = report.anomalies.map((anomaly) => {
      let element: Element | null = null;
      try { element = document.querySelector(anomaly.targetIds[0] ?? ""); } catch { element = null; }
      return { element, anomaly };
    });
    const controls = [...document.querySelectorAll("input, select, textarea")].map((element): HtmlControl => {
      const tag = element.tagName.toLowerCase();
      const name = element.getAttribute("name") ?? undefined;
      const id = element.getAttribute("id") ?? undefined;
      const inputType = tag === "input" ? (element.getAttribute("type") ?? "text").toLowerCase() : undefined;
      const labelledBy = clean(element.getAttribute("aria-labelledby")).split(" ").filter(Boolean)
        .map((part) => clean(document.getElementById(part)?.textContent)).join(" ");
      const labelElement = (id ? [...document.querySelectorAll("label")].find((item) => item.htmlFor === id) : undefined) ?? element.closest("label");
      let labelText = "";
      if (labelElement) {
        const copy = labelElement.cloneNode(true) as Element;
        copy.querySelectorAll("input, select, textarea").forEach((child) => child.remove());
        labelText = clean(copy.textContent);
      }
      const label = labelledBy || clean(element.getAttribute("aria-label")) || labelText;
      const errorAssociation = ["aria-describedby", "aria-errormessage"].filter((key) =>
        clean(element.getAttribute(key)).split(" ").some((part) => part && document.getElementById(part)));
      if (element.hasAttribute("aria-invalid")) errorAssociation.push("aria-invalid");
      const options = tag === "select"
        ? [...element.querySelectorAll("option")].map((option) => option.getAttribute("value") ?? clean(option.textContent))
        : inputType === "radio" ? [element.getAttribute("value") ?? "on"] : undefined;
      const location = dom.nodeLocation(element);
      return {
        file: displayPath,
        line: location?.startLine ?? 1,
        column: location?.startCol ?? 1,
        ...(name ?? id ? { field: (name ?? id)! } : {}),
        tag,
        ...(inputType ? { inputType } : {}),
        required: element.hasAttribute("required") || element.getAttribute("aria-required") === "true",
        requiredIndicator: /[*＊]|必須|\brequired\b/i.test(label),
        ...(label ? { label } : {}),
        errorAssociation,
        ...(options ? { options } : {}),
        hidden: inputType === "hidden" || element.closest("[hidden]") !== null || element.closest('[aria-hidden="true"]') !== null,
        disabled: element.hasAttribute("disabled") || element.closest("fieldset[disabled]") !== null,
        selector: name ? `${tag}[name=${JSON.stringify(name)}]` : id ? `${tag}[id=${JSON.stringify(id)}]` : tag,
        findings: findings.filter((item) => item.element === element).map(({ anomaly }) => ({ id: anomaly.id, code: anomaly.code, severity: anomaly.severity }))
      };
    });
    return { controls, boundaries: report.boundaries };
  } finally {
    dom.window.close();
  }
}
