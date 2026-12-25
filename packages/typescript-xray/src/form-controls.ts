import ts from "typescript";
import type { FormControl } from "@ai-in-the-loop/xray-core";
import type { Project } from "./project.js";

const NATIVE = new Set(["input", "select", "textarea"]);

type Attributes = Map<string, ts.JsxAttribute>;

function attributes(node: ts.JsxOpeningLikeElement): { named: Attributes; spreads: ts.Expression[] } {
  const named: Attributes = new Map();
  const spreads: ts.Expression[] = [];
  for (const property of node.attributes.properties) {
    if (ts.isJsxAttribute(property)) named.set(property.name.getText(), property);
    else spreads.push(property.expression);
  }
  return { named, spreads };
}

// Returns the static string, true for a bare attribute, or null when the value is computed.
function value(attribute: ts.JsxAttribute | undefined): string | boolean | null | undefined {
  if (!attribute) return undefined;
  const initializer = attribute.initializer;
  if (!initializer) return true;
  if (ts.isStringLiteral(initializer)) return initializer.text;
  const expression = ts.isJsxExpression(initializer) ? initializer.expression : undefined;
  if (!expression) return null;
  if (ts.isStringLiteralLike(expression) || ts.isNumericLiteral(expression)) return expression.text;
  if (expression.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (expression.kind === ts.SyntaxKind.FalseKeyword) return false;
  return null;
}

const text = (item: string | boolean | null | undefined): string | undefined => typeof item === "string" ? item : undefined;
const enabled = (item: string | boolean | null | undefined): boolean => item !== undefined && item !== false && item !== "false" && item !== null;

function jsxText(node: ts.Node): string {
  if (ts.isJsxText(node)) return node.text;
  if (ts.isJsxExpression(node)) return node.expression && ts.isStringLiteralLike(node.expression) ? node.expression.text : "";
  if (ts.isJsxElement(node) && NATIVE.has(node.openingElement.tagName.getText())) return "";
  return ts.isJsxElement(node) || ts.isJsxFragment(node) ? node.children.map(jsxText).join("") : "";
}

const clean = (item: string): string => item.replace(/\s+/g, " ").trim();
const marked = (label: string | undefined): boolean => Boolean(label && /[*＊]|必須|\brequired\b/i.test(label));

export function extractJsxControls(project: Project): FormControl[] {
  const output: FormControl[] = [];
  for (const entry of project.files.values()) {
    if (entry.isTest || !entry.relative.endsWith(".tsx")) continue;
    const source = project.program.getSourceFile(entry.file);
    if (!source) continue;
    const labels = new Map<string, string>();
    const ids = new Set<string>();
    // Names bound from a call, such as `const f = register("email")` or a `{ field }` render prop.
    const callBound = new Set<string>(["field"]);
    const collect = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer)) callBound.add(node.name.text);
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const { named } = attributes(node);
        const id = text(value(named.get("id")));
        if (id) ids.add(id);
        const target = text(value(named.get("htmlFor")));
        if (node.tagName.getText() === "label" && target && ts.isJsxElement(node.parent)) labels.set(target, clean(jsxText(node.parent)));
      }
      ts.forEachChild(node, collect);
    };
    collect(source);

    const visit = (node: ts.Node): void => {
      ts.forEachChild(node, visit);
      if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) return;
      const tag = node.tagName.getText();
      const { named, spreads } = attributes(node);
      const register = spreads.find((item): item is ts.CallExpression => ts.isCallExpression(item) && /(?:^|\.)register$/.test(item.expression.getText()));
      const computed = spreads.some((item) => ts.isCallExpression(item) || (ts.isIdentifier(item) && callBound.has(item.text)));
      const controlled = named.has("onChange") && (named.has("value") || named.has("checked"));
      const custom = !NATIVE.has(tag) && /^[A-Z]|\./.test(tag) && (named.has("name") || computed || controlled);
      if (!NATIVE.has(tag) && !custom) return;

      const name = value(named.get("name"));
      const argument = register?.arguments[0];
      const registered = argument && ts.isStringLiteralLike(argument) ? argument.text : undefined;
      const id = text(value(named.get("id")));
      const field = text(name) ?? registered ?? (name === undefined && spreads.length === 0 ? id : undefined);
      let dynamic: string | undefined;
      if (name === null || (register && registered === undefined)) dynamic = "field name is computed at runtime";
      else if (custom) dynamic = "custom component; rendered attributes are unknown";
      else if (spreads.some((item) => item !== register)) dynamic = "spread props may override attributes";
      else if (field === undefined && controlled) dynamic = "controlled input without a name; its field is unknown";

      let wrapper: ts.Node | undefined = node.parent;
      while (wrapper && !(ts.isJsxElement(wrapper) && wrapper.openingElement.tagName.getText() === "label")) wrapper = wrapper.parent;
      const label = text(value(named.get("aria-label")))
        ?? (id ? labels.get(id) : undefined)
        ?? (wrapper ? clean(jsxText(wrapper)) : undefined);

      const errorAssociation: string[] = [];
      for (const key of ["aria-describedby", "aria-errormessage"]) {
        const reference = value(named.get(key));
        if (typeof reference === "string" && reference.split(/\s+/).some((part) => ids.has(part))) errorAssociation.push(key);
        else if (reference === null) errorAssociation.push(`${key} (computed)`);
      }
      if (named.has("aria-invalid")) errorAssociation.push("aria-invalid");

      let options: string[] | undefined;
      let dynamicOptions = false;
      if (tag === "select" && ts.isJsxOpeningElement(node)) {
        options = [];
        const walk = (child: ts.Node): void => {
          if (ts.isJsxExpression(child) && child.expression && !ts.isStringLiteralLike(child.expression)) { dynamicOptions = true; return; }
          if (ts.isJsxElement(child) && child.openingElement.tagName.getText() === "option") {
            const option = value(attributes(child.openingElement).named.get("value"));
            if (option === null) dynamicOptions = true;
            else options!.push(typeof option === "string" ? option : clean(jsxText(child)));
          } else if (ts.isJsxSelfClosingElement(child) && child.tagName.getText() === "option") {
            const option = text(value(attributes(child).named.get("value")));
            if (option !== undefined) options!.push(option);
          } else ts.forEachChild(child, walk);
        };
        (node.parent as ts.JsxElement).children.forEach(walk);
      }

      const inputType = tag === "input" ? text(value(named.get("type"))) ?? (named.has("type") ? undefined : "text") : undefined;
      if (inputType === "radio") {
        const option = text(value(named.get("value")));
        if (option !== undefined) options = [option];
        else dynamicOptions = true;
      }

      const point = source.getLineAndCharacterOfPosition(node.getStart(source));
      const attribute = text(name) ?? registered;
      output.push({
        file: entry.relative,
        line: point.line + 1,
        column: point.character + 1,
        ...(field !== undefined ? { field } : {}),
        ...(dynamic ? { dynamic } : {}),
        tag,
        ...(inputType ? { inputType } : {}),
        required: enabled(value(named.get("required"))) || enabled(value(named.get("aria-required"))),
        requiredIndicator: marked(label),
        ...(label ? { label } : {}),
        errorAssociation,
        ...(options ? { options } : {}),
        ...(dynamicOptions ? { dynamicOptions } : {}),
        hidden: enabled(value(named.get("hidden"))) || inputType === "hidden",
        disabled: enabled(value(named.get("disabled"))),
        selector: attribute ? `${tag}[name=${JSON.stringify(attribute)}]` : id ? `${tag}[id=${JSON.stringify(id)}]` : tag
      });
    };
    visit(source);
  }
  return output;
}
