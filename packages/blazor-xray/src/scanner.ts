import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { ArtifactUnit, ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";
import type { BlazorFinding, BlazorParsedFile, BlazorScanOptions, BlazorSourceEdit } from "./model.js";
import { findMatchingBrace, lineAndColumn, maskCommentsAndLiterals, parseRazorFile } from "./parser.js";

export const BLAZOR_RULES = [
  "BLZ-001", "BLZ-002", "BLZ-003", "BLZ-004", "BLZ-005", "BLZ-006", "BLZ-007", "BLZ-008",
  "BLZ-009", "BLZ-010", "BLZ-011", "BLZ-012", "BLZ-013", "BLZ-014", "BLZ-015", "BLZ-016"
] as const;

const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;

interface MethodBody {
  name: string;
  start: number;
  bodyStart: number;
  bodyEnd: number;
  prefix: string;
  returnType: string;
  parameters: string;
  isAsync: boolean;
}

function hash(source: string | Buffer): string {
  return createHash("sha256").update(source).digest("hex");
}

function supportedName(filePath: string): boolean {
  const name = path.basename(filePath).toLowerCase();
  return name.endsWith(".razor") || name.endsWith(".razor.cs") || name.endsWith(".razor.css") || name === "program.cs";
}

export function isSupportedBlazorFile(filePath: string): boolean {
  return supportedName(filePath);
}

function patchFor(edit: BlazorSourceEdit, anomalyId: string) {
  return {
    id: `${anomalyId}-patch`,
    signature: `${edit.start}:${edit.end}:${edit.replacement}`,
    anomalyId,
    op: "replace-text",
    unitIndex: 0,
    targetId: "source",
    arguments: { start: edit.start, end: edit.end, replacement: edit.replacement },
    rationale: edit.description
  };
}

function issue(filePath: string, source: string, finding: BlazorFinding): XrayAnomaly {
  const start = lineAndColumn(source, finding.offset);
  const end = lineAndColumn(source, finding.endOffset);
  const id = `${finding.code}-${finding.offset}-${createHash("sha1").update(path.basename(filePath) + source.slice(finding.offset, finding.endOffset)).digest("hex").slice(0, 8)}`;
  return {
    id,
    code: finding.code,
    severity: finding.severity,
    unitIndex: 0,
    targetIds: [path.basename(filePath)],
    message: finding.message,
    evidence: finding.evidence ?? {},
    location: { ...start, endLine: end.line, endColumn: end.column },
    remediationHint: finding.remediationHint,
    review: { disposition: finding.autoFixable ? "automatic" : "ai_review", reason: finding.remediationHint },
    suggestedPatches: finding.edit ? [patchFor(finding.edit, id)] : undefined
  };
}

function matchingParenthesis(source: string, openParenthesis: number): number {
  let depth = 1;
  for (let index = openParenthesis + 1; index < source.length; index += 1) {
    if (source[index] === "(") depth += 1;
    else if (source[index] === ")") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return source.length;
}

function isInsideConditional(source: string, offset: number): boolean {
  const block = /\bif\s*\([\s\S]*?\)\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = block.exec(source)) !== null) {
    const openBrace = match.index + match[0].lastIndexOf("{");
    const end = findMatchingBrace(source, openBrace);
    if (offset > openBrace && offset < end) return true;
    block.lastIndex = Math.max(block.lastIndex, end);
  }
  return /\bif\s*\([\s\S]*\)\s*$/.test(source.slice(0, offset));
}

function methodBodies(source: string): MethodBody[] {
  const masked = maskCommentsAndLiterals(source);
  const methods: MethodBody[] = [];
  const regex = /\b((?:(?:public|private|internal|protected|static|virtual|override|sealed|partial)\s+)*)((?:async)\s+)?([A-Za-z0-9_<>,?.\[\]]+)\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)\s*\{/gm;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(masked)) !== null) {
    const bodyStart = match.index + match[0].lastIndexOf("{");
    const bodyEnd = findMatchingBrace(source, bodyStart);
    methods.push({
      name: match[4] ?? "",
      start: match.index,
      bodyStart,
      bodyEnd,
      prefix: match[1] ?? "",
      isAsync: Boolean(match[2]),
      returnType: match[3] ?? "",
      parameters: match[5] ?? ""
    });
    regex.lastIndex = Math.max(regex.lastIndex, bodyEnd);
  }
  return methods;
}

function pushMatches(findings: BlazorFinding[], masked: string, regex: RegExp, create: (match: RegExpExecArray) => BlazorFinding | undefined): void {
  regex.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(masked)) !== null) {
    const finding = create(match);
    if (finding) findings.push(finding);
    if (match[0].length === 0) regex.lastIndex += 1;
  }
}

function scanCsharpBody(filePath: string, source: string, findings: BlazorFinding[]): void {
  const masked = maskCommentsAndLiterals(source);
  for (const method of methodBodies(source)) {
    const body = source.slice(method.bodyStart, method.bodyEnd);
    const maskedBody = masked.slice(method.bodyStart, method.bodyEnd);
    if (/^(OnInitialized|OnParametersSet)$/.test(method.name)) {
      pushMatches(findings, maskedBody, /([A-Za-z0-9_.()<>]+)\s*\.\s*(?:Result\b|Wait\s*\(\s*\))/g, (match) => ({
        code: "BLZ-001",
        severity: "error",
        offset: method.bodyStart + match.index,
        endOffset: method.bodyStart + match.index + match[0].length,
        message: `${method.name} blocks on an asynchronous operation with ${match[0].trim()}.`,
        remediationHint: `Promote ${method.name} to ${method.name}Async() and await the operation.`,
        evidence: { method: method.name, expression: body.slice(match.index, match.index + match[0].length) },
        edit: { start: method.bodyStart + match.index, end: method.bodyStart + match.index + match[0].length, replacement: `await ${match[1]}`, description: "Replace blocking wait with await" },
        autoFixable: true
      }));
    }
    if (/^(OnInitializedAsync|OnParametersSetAsync)$/.test(method.name)) {
      pushMatches(findings, maskedBody, /\b(?:IJSRuntime|JSRuntime|JS|Js|[A-Za-z0-9_]+Js|[A-Za-z0-9_]+JS)\s*\.\s*(?:InvokeAsync|InvokeVoidAsync)\s*(?:<[^>]+>)?\s*\(/g, (match) => ({
        code: "BLZ-002",
        severity: "error",
        offset: method.bodyStart + match.index,
        endOffset: method.bodyStart + match.index + match[0].length,
        message: `${method.name} calls JavaScript before the interactive render lifecycle is ready.`,
        remediationHint: "Move the call into OnAfterRenderAsync(bool firstRender) behind a firstRender guard.",
        evidence: { method: method.name }
      }));
    }
    if (/^OnAfterRender(?:Async)?$/.test(method.name) && /\bStateHasChanged\s*\(\s*\)/.test(maskedBody)) {
      const call = /\bStateHasChanged\s*\(\s*\)/.exec(maskedBody);
      const guarded = call && isInsideConditional(maskedBody, call.index);
      if (call && !guarded) findings.push({
        code: "BLZ-003",
        severity: "error",
        offset: method.bodyStart + call.index,
        endOffset: method.bodyStart + call.index + call[0].length,
        message: `${method.name} calls StateHasChanged without a first-render condition and can create a render loop.`,
        remediationHint: "Guard render state changes with firstRender or remove the forced render."
      });
    }
    const taskRun = /\bTask\.Run\s*\(/g;
    let taskMatch: RegExpExecArray | null;
    while ((taskMatch = taskRun.exec(maskedBody)) !== null) {
      const openParenthesis = taskMatch.index + taskMatch[0].lastIndexOf("(");
      const taskEnd = matchingParenthesis(maskedBody, openParenthesis);
      const state = /\bStateHasChanged\s*\(\s*\)/.exec(maskedBody.slice(openParenthesis, taskEnd));
      if (state?.index !== undefined) {
        const absolute = openParenthesis + state.index;
        findings.push({
          code: "BLZ-005",
          severity: "error",
          offset: method.bodyStart + absolute,
          endOffset: method.bodyStart + absolute + state[0].length,
          message: "StateHasChanged is called from work that may run outside the renderer synchronization context.",
          remediationHint: "Use await InvokeAsync(StateHasChanged) for renderer state updates."
        });
      }
      taskRun.lastIndex = Math.max(taskRun.lastIndex, taskEnd);
    }
  }

  const subscriptions = [...masked.matchAll(/([A-Za-z0-9_.]+)\s*\+=\s*[A-Za-z0-9_.]+/g)];
  if (subscriptions.length > 0 && !/\b(?:IDisposable|IAsyncDisposable)\b/.test(source)) {
    const subscription = subscriptions[0];
    if (subscription?.index !== undefined) findings.push({
      code: "BLZ-004",
      severity: "warning",
      offset: subscription.index,
      endOffset: subscription.index + subscription[0].length,
      message: "The component subscribes to an event without implementing IDisposable or IAsyncDisposable.",
      remediationHint: "Unsubscribe matching events in Dispose() or DisposeAsync().",
      evidence: { filePath }
    });
  }

  const parameter = /\[Parameter\][\s\S]{0,180}?\b(?:public\s+)?[A-Za-z0-9_<>,?.\[\]]+\s+([A-Za-z0-9_]+)\s*\{[^}]*\}/g;
  let parameterMatch: RegExpExecArray | null;
  while ((parameterMatch = parameter.exec(source)) !== null) {
    const name = parameterMatch[1] ?? "";
    const assignment = new RegExp(`\\b${name}\\s*(?:=|\\+\\+=|-=|\\*=/|\\/=)`);
    const after = source.slice(parameterMatch.index + parameterMatch[0].length);
    const mutation = assignment.exec(maskCommentsAndLiterals(after));
    if (mutation?.index !== undefined) findings.push({
      code: "BLZ-006",
      severity: "warning",
      offset: parameterMatch.index + parameterMatch[0].length + mutation.index,
      endOffset: parameterMatch.index + parameterMatch[0].length + mutation.index + mutation[0].length,
      message: `[Parameter] property ${name} is mutated by the component.`,
      remediationHint: `Copy ${name} into local state or emit a changed event instead of mutating the parameter.`,
      evidence: { property: name }
    });
  }
}

function scanRazor(parsed: BlazorParsedFile, options: BlazorScanOptions, findings: BlazorFinding[]): void {
  const source = parsed.source;
  const masked = maskCommentsAndLiterals(source);
  for (const element of parsed.markupElements) {
    const attributes = Object.keys(element.attributes);
    if (attributes.includes("Value") && attributes.includes("ValueChanged") && !attributes.includes("ValueExpression")) {
      const value = element.attributes.Value?.value.replace(/^@?"|"$/g, "");
      const insertion = element.endOffset - 1;
      findings.push({
        code: "BLZ-007",
        severity: "error",
        offset: element.offset,
        endOffset: element.endOffset,
        message: `<${element.tagName}> supplies Value and ValueChanged without ValueExpression.`,
        remediationHint: "Add a ValueExpression bound to the same model expression.",
        ...(value ? { edit: { start: insertion, end: insertion, replacement: ` ValueExpression="@(() => ${value})"`, description: "Add missing ValueExpression" }, autoFixable: true } : {})
      });
    }
  }

  pushMatches(findings, masked, /@foreach\s*\(\s*var\s+([A-Za-z0-9_]+)\s+in\s+[^)]+\)\s*\{\s*<([A-Za-z][A-Za-z0-9._-]*)([^>]*)>/g, (match) => {
    if (/\b@key\s*=/.test(match[3] ?? "")) return undefined;
    const tagStart = match.index + match[0].lastIndexOf("<");
    const insertion = tagStart + 1 + (match[2]?.length ?? 0);
    return {
      code: "BLZ-008",
      severity: "warning",
      offset: match.index,
      endOffset: match.index + match[0].length,
      message: `The @foreach loop rendering <${match[2]}> does not declare an @key.`,
      remediationHint: "Add a stable @key so Blazor can preserve DOM identity when the collection changes.",
      evidence: { item: match[1] ?? null },
      edit: { start: insertion, end: insertion, replacement: ` @key="${match[1]}"`, description: "Add stable @key to foreach element" },
      autoFixable: true
    };
  });

  const interactive = /@(onclick|bind(?:-[A-Za-z0-9_]+)?)\b/.exec(masked);
  if (parsed.routes.length > 0 && interactive && !parsed.renderMode) {
    findings.push({
      code: "BLZ-009",
      severity: "error",
      offset: interactive.index,
      endOffset: interactive.index + interactive[0].length,
      message: "This routable component contains interactive events but has no @rendermode directive.",
      remediationHint: `Add @rendermode ${options.defaultRenderMode ?? "InteractiveServer"} or configure the render mode at a parent boundary.`,
      evidence: { route: parsed.routes[0] ?? null },
      edit: { start: 0, end: 0, replacement: `@rendermode ${options.defaultRenderMode ?? "InteractiveServer"}\n`, description: "Add configured Blazor render mode" },
      autoFixable: true
    });
  }

  if (parsed.renderMode?.includes("InteractiveWebAssembly") || parsed.renderMode?.includes("InteractiveAuto")) {
    for (const injected of parsed.injects) {
      if (!/(DbContext|IConfiguration|ConfigurationManager|IWebHostEnvironment)/.test(injected.type)) continue;
      const directive = parsed.directives.find((item) => item.name === "inject" && item.line === injected.line);
      if (directive) findings.push({
        code: "BLZ-010",
        severity: "error",
        offset: directive.offset,
        endOffset: directive.endOffset,
        message: `${injected.type} is injected into a component that can execute in the browser.`,
        remediationHint: "Move server-only access behind an API and inject an HTTP or client service instead.",
        evidence: { injectedType: injected.type, renderMode: parsed.renderMode }
      });
    }
  }

  const editForm = /<EditForm\b([^>]*)>/g;
  let form: RegExpExecArray | null;
  while ((form = editForm.exec(source)) !== null) {
    const attributes = form[1] ?? "";
    const model = /\bModel\s*=/.test(attributes);
    const context = /\bEditContext\s*=/.exec(attributes);
    if (model && context?.index !== undefined) {
      const start = form.index + (form[0].indexOf("EditContext"));
      const raw = /\s*EditContext\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/.exec(form[0]);
      findings.push({
        code: "BLZ-011",
        severity: "error",
        offset: start,
        endOffset: start + (raw?.[0].length ?? "EditContext".length),
        message: "EditForm specifies both Model and EditContext, which is invalid at runtime.",
        remediationHint: "Keep exactly one of Model or EditContext.",
        edit: raw ? { start: form.index + raw.index, end: form.index + raw.index + raw[0].length, replacement: "", description: "Remove duplicate EditContext attribute" } : undefined,
        autoFixable: Boolean(raw)
      });
    }
    const close = source.indexOf("</EditForm>", form.index + form[0].length);
    const bodyEnd = close >= 0 ? close : source.length;
    const body = source.slice(form.index + form[0].length, bodyEnd);
    if (!/<DataAnnotationsValidator\b|<FluentValidationValidator\b/.test(body)) {
      findings.push({
        code: "BLZ-012",
        severity: "warning",
        offset: form.index,
        endOffset: form.index + form[0].length,
        message: "EditForm does not contain a validation component.",
        remediationHint: "Add DataAnnotationsValidator or the project's configured validator.",
        edit: { start: form.index + form[0].length, end: form.index + form[0].length, replacement: "\n    <DataAnnotationsValidator />", description: "Add DataAnnotationsValidator to EditForm" },
        autoFixable: true
      });
    }
  }

  pushMatches(findings, source, /@\(\s*\(MarkupString\)\s*[^)]+\s*\)/g, (match) => ({
    code: "BLZ-014",
    severity: "error",
    offset: match.index,
    endOffset: match.index + match[0].length,
    message: "MarkupString renders a value as unescaped HTML.",
    remediationHint: "Sanitize untrusted values before converting them to MarkupString, or render text normally.",
    evidence: { risk: "XSS" }
  }));

  const routeConstraint = /\{([A-Za-z0-9_]+):([A-Za-z0-9_]+)\}/;
  for (const route of parsed.routes) {
    const match = routeConstraint.exec(route);
    if (!match) continue;
    const parameter = parsed.parameters.find((item) => item.name.toLowerCase() === match[1]?.toLowerCase());
    if (parameter?.constraint && parameter.constraint !== match[2]) findings.push({
      code: "BLZ-016",
      severity: "error",
      offset: parameter.offset,
      endOffset: parameter.offset + parameter.name.length,
      message: `Route parameter ${match[1]} has constraint ${match[2]}, but [Parameter] ${parameter.name} is ${parameter.type}.`,
      remediationHint: `Align the ${parameter.name} property type with the route constraint.`,
      evidence: { parameter: parameter.name, routeConstraint: match[2] ?? null, propertyType: parameter.type }
    });
  }

  for (const block of parsed.codeBlocks) {
    const inlineFindings: BlazorFinding[] = [];
    scanCsharpBody(parsed.filePath, block.content, inlineFindings);
    for (const finding of inlineFindings) {
      finding.offset += block.startOffset;
      finding.endOffset += block.startOffset;
      if (finding.edit) {
        finding.edit.start += block.startOffset;
        finding.edit.end += block.startOffset;
      }
      findings.push(finding);
    }
  }
}

function scanCss(source: string, findings: BlazorFinding[]): void {
  const selector = /(^|\})\s*([^{}]+)\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = selector.exec(source)) !== null) {
    const value = match[2]?.trim() ?? "";
    const childOrBootstrap = /\.[A-Z][A-Za-z0-9_-]*|\.(?:btn|navbar|form-control|table|card)\b/.test(value);
    if (!childOrBootstrap || value.includes("::deep")) continue;
    findings.push({
      code: "BLZ-015",
      severity: "warning",
      offset: match.index + match[0].indexOf(value),
      endOffset: match.index + match[0].indexOf(value) + value.length,
      message: `Scoped CSS selector ${value} may need ::deep for a child component or library class.`,
      remediationHint: "Add ::deep at the component boundary only after confirming the rendered selector scope."
    });
  }
}

export function scanBlazorContent(filePath: string, source: string, options: BlazorScanOptions = {}, codeBehind?: { filePath: string; source: string }): ScanResult {
  const absolutePath = path.resolve(filePath);
  const findings: BlazorFinding[] = [];
  const lower = path.basename(absolutePath).toLowerCase();
  if (lower.endsWith(".razor")) {
    const parsed = parseRazorFile(absolutePath, source, codeBehind?.filePath, codeBehind?.source);
    scanRazor(parsed, options, findings);
  } else if (lower.endsWith(".razor.cs") || lower === "program.cs") {
    scanCsharpBody(absolutePath, source, findings);
  } else if (lower.endsWith(".razor.css")) {
    scanCss(source, findings);
  }
  const anomalies = findings.map((finding) => issue(absolutePath, source, finding));
  const unit: ArtifactUnit = {
    index: 0,
    name: path.basename(absolutePath),
    hidden: false,
    sourcePath: absolutePath,
    shapes: []
  };
  return {
    schemaVersion: "1.0.0",
    scanId: `blazor-${hash(source).slice(0, 16)}`,
    domain: "blazor",
    provider: "BLAZOR-X-RAY",
    targetPath: absolutePath,
    targetHash: hash(source),
    scannedAt: new Date().toISOString(),
    summary: {
      targetCount: 1,
      errorCount: anomalies.filter((item) => item.severity === "error").length,
      warningCount: anomalies.filter((item) => item.severity === "warning").length,
      infoCount: anomalies.filter((item) => item.severity === "info").length
    },
    units: [unit],
    anomalies
  };
}

export async function scanBlazor(filePath: string, options: BlazorScanOptions = {}): Promise<ScanResult> {
  const absolutePath = path.resolve(filePath);
  if (!isSupportedBlazorFile(absolutePath)) throw new Error(`Unsupported BLAZOR-X-RAY file: ${absolutePath}`);
  const information = await stat(absolutePath);
  if (information.size > (options.maxBytes ?? DEFAULT_MAX_BYTES)) throw new Error(`Blazor source exceeds maxBytes (${information.size}).`);
  const source = await readFile(absolutePath, "utf8");
  return scanBlazorContent(absolutePath, source, options);
}
