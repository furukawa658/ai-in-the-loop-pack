export interface AuditOptions {
  bestPractice: boolean;
  disabledRules: string[];
  preload: boolean;
}

export interface RawFinding {
  code: string;
  severity: "error" | "warning" | "info";
  selector: string;
  message: string;
  kind: "violation" | "incomplete" | "dom";
  html: string;
  element: string;
  help?: string;
  helpUrl?: string;
  wcag?: string[];
  detail?: string;
}

export interface AuditOutput {
  engineVersion: string;
  elementCount: number;
  findings: RawFinding[];
}

// Serialized with toString() into jsdom and CDP pages: it must not reference anything outside its own body.
export async function auditInPage(options: AuditOptions): Promise<string> {
  const axe = (window as unknown as { axe: any }).axe;
  const findings: RawFinding[] = [];
  // A form control's name ("children", "matches", ...) shadows that member on its <form>, so read through the prototypes.
  const read = <T>(prototype: object, name: string, node: Node): T => Object.getOwnPropertyDescriptor(prototype, name)!.get!.call(node) as T;
  const attributeOf = (element: Element, name: string): string | null => Element.prototype.getAttribute.call(element, name);
  const has = (element: Element, name: string): boolean => Element.prototype.hasAttribute.call(element, name);
  const matches = (element: Element, selector: string): boolean => Element.prototype.matches.call(element, selector);
  const nameOf = (element: Element): string => read(Element.prototype, "localName", element);
  const snippet = (element: Element): string => read<string>(Element.prototype, "outerHTML", element).replace(/\s+/g, " ").slice(0, 200);
  const startTag = (element: Element): string => {
    const attributes = Array.from(read<NamedNodeMap>(Element.prototype, "attributes", element), (item) => ` ${item.name}="${item.value}"`);
    return `<${nameOf(element)}${attributes.join("")}>`.replace(/\s+/g, " ").slice(0, 500);
  };
  const selectorOf = (element: Element): string => {
    const parts: string[] = [];
    let current: Element | null = element;
    while (current) {
      const id = attributeOf(current, "id");
      if (id && document.querySelectorAll(`#${CSS_escape(id)}`).length === 1) {
        parts.unshift(`#${CSS_escape(id)}`);
        break;
      }
      const tag = nameOf(current);
      const parent: Element | null = read(Node.prototype, "parentElement", current);
      const siblings = parent ? Array.from(read<HTMLCollection>(Element.prototype, "children", parent)).filter((child) => nameOf(child) === tag) : [];
      parts.unshift(siblings.length > 1 ? `${tag}:nth-of-type(${siblings.indexOf(current) + 1})` : tag);
      current = parent;
    }
    return parts.join(" > ");
  };
  function CSS_escape(value: string): string {
    if (value === "-") return "\\-";
    return value
      .replace(/[^A-Za-z0-9_\u0080-\uffff-]/g, (character) => (character < " " || character === "\u007f" ? `\\${character.charCodeAt(0).toString(16)} ` : `\\${character}`))
      .replace(/^(-?)(\d)/, (_match, dash, digit) => `${dash}\\3${digit} `);
  }
  const add = (code: string, severity: RawFinding["severity"], element: Element, message: string, detail?: string): void => {
    findings.push({ code, severity, selector: selectorOf(element), message, kind: "dom", html: snippet(element), element: startTag(element), detail });
  };

  const byId = new Map<string, Element[]>();
  for (const element of Array.from(document.querySelectorAll("[id]"))) {
    const id = element.getAttribute("id") ?? "";
    if (id) byId.set(id, [...(byId.get(id) ?? []), element]);
  }
  for (const [id, elements] of byId) {
    for (const element of elements.slice(1)) add("A11Y-001", "error", element, `Duplicate id "${id}" breaks label, ARIA, and fragment targets.`, id);
  }

  for (const attribute of ["aria-labelledby", "aria-describedby", "aria-errormessage", "aria-controls", "aria-activedescendant", "for"]) {
    const scope = attribute === "for" ? "label[for]" : `[${attribute}]`;
    for (const element of Array.from(document.querySelectorAll(scope))) {
      // A collapsed popup may legitimately not be rendered yet.
      if (attribute === "aria-controls" && attributeOf(element, "aria-expanded") === "false") continue;
      const missing = (attributeOf(element, attribute) ?? "").split(/\s+/).filter((id) => id && !byId.has(id));
      if (missing.length) add("A11Y-002", "error", element, `${attribute} references missing id: ${missing.join(", ")}.`, `${attribute}=${missing.join(" ")}`);
    }
  }

  for (const element of Array.from(document.querySelectorAll("a[href^='#'], area[href^='#']"))) {
    const fragment = (attributeOf(element, "href") ?? "").slice(1);
    if (!fragment || fragment.toLowerCase() === "top" || /^([!/]|:~:)/.test(fragment)) continue;
    let decoded = fragment;
    try { decoded = decodeURIComponent(fragment); } catch { /* keep the raw fragment */ }
    if (!byId.has(fragment) && !byId.has(decoded) && document.getElementsByName(decoded).length === 0) {
      add("A11Y-003", "warning", element, `In-page link target "#${fragment}" does not exist.`, fragment);
    }
  }

  const widgets = ["button", "link", "checkbox", "switch", "textbox", "searchbox", "combobox", "slider"];
  for (const element of Array.from(document.querySelectorAll("[role]"))) {
    const role = (attributeOf(element, "role") ?? "").trim().split(/\s+/)[0]!.toLowerCase();
    if (!widgets.includes(role)) continue;
    if (matches(element, "button, input, select, textarea, summary, a[href], area[href], [tabindex], [contenteditable]:not([contenteditable='false'])")) continue;
    if (nameOf(element) === "a" && has(element, "xlink:href")) continue;
    if (Element.prototype.closest.call(element, "[aria-disabled='true'], [inert], [hidden], [aria-hidden='true'], [aria-activedescendant]")) continue;
    add("A11Y-004", "error", element, `role="${role}" element cannot receive keyboard focus.`, role);
  }

  for (const element of Array.from(document.querySelectorAll("[aria-invalid]"))) {
    if (["", "false"].includes(attributeOf(element, "aria-invalid") ?? "")) continue;
    if (has(element, "aria-errormessage") || has(element, "aria-describedby")) continue;
    add("A11Y-005", "warning", element, "Invalid control has no aria-errormessage or aria-describedby relationship.");
  }

  const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", ...(options.bestPractice ? ["best-practice"] : [])];
  const rules: Record<string, { enabled: boolean }> = { tabindex: { enabled: true } };
  for (const rule of options.disabledRules) rules[rule] = { enabled: false };
  // Preloading fetches stylesheets named by the page, which a static scan of untrusted HTML must never do.
  const results = await axe.run(document, { runOnly: { type: "tag", values: tags }, rules, iframes: false, preload: options.preload, resultTypes: ["violations", "incomplete"] });
  for (const [kind, list] of [["violation", results.violations], ["incomplete", results.incomplete]] as const) {
    for (const rule of list) {
      // A crashed rule must stay visible; otherwise the scan would look cleaner than it is.
      if (rule.error) {
        findings.push({ code: "A11Y-000", severity: "warning", selector: rule.id, message: `Rule ${rule.id} could not be evaluated.`, kind: "incomplete", html: "", element: "", detail: rule.id, help: String(rule.error.message ?? rule.error).slice(0, 300) });
        continue;
      }
      for (const node of rule.nodes) {
        const selector = node.target.flat().join(" >>> ");
        let target: Element | null = null;
        try { target = document.querySelector(selector); } catch { /* shadow DOM selectors are not queryable */ }
        findings.push({
          element: target ? startTag(target) : String(node.html).replace(/\s+/g, " ").slice(0, 500),
          code: `A11Y-AXE-${rule.id}`,
          severity: kind === "incomplete" || rule.impact === "minor" ? "info" : rule.impact === "moderate" ? "warning" : "error",
          selector,
          message: kind === "incomplete" ? `Manual review required: ${rule.help}.` : `${rule.help}.`,
          kind,
          html: String(node.html).replace(/\s+/g, " ").slice(0, 200),
          help: String(node.failureSummary ?? rule.description).slice(0, 600),
          helpUrl: rule.helpUrl,
          wcag: rule.tags.filter((tag: string) => /^wcag\d{3,}$/.test(tag))
        });
      }
    }
  }

  const output: AuditOutput = { engineVersion: axe.version, elementCount: document.getElementsByTagName("*").length, findings };
  return JSON.stringify(output);
}
