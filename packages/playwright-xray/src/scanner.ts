import { createHash } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";
import type { ArtifactUnit, ScanResult, XrayAnomaly, XrayPatch } from "@ai-in-the-loop/xray-core";

export interface PlaywrightScanOptions {
  maxBytes?: number;
  maxDirectLocatorsInSpec?: number;
  maxAllowedTimeoutMs?: number;
}

export interface PlaywrightMetrics {
  testCount: number;
  assertionCount: number;
  skipCount: number;
  sleepCount: number;
  maxTimeoutMs: number;
}

export interface PlaywrightMutationGuard {
  allowed: boolean;
  violations: string[];
  before: PlaywrightMetrics;
  after: PlaywrightMetrics;
}

export interface PlaywrightRepairResult {
  before: ScanResult;
  after: ScanResult;
  modified: boolean;
  actions: string[];
  guard: PlaywrightMutationGuard;
}

interface SourceEdit {
  start: number;
  end: number;
  replacement: string;
  description: string;
}

const supportedExtensions = new Set([".js", ".jsx", ".ts", ".tsx"]);
const asyncMethods = new Set([
  "goto",
  "click",
  "dblclick",
  "fill",
  "type",
  "press",
  "check",
  "uncheck",
  "selectOption",
  "hover",
  "focus",
  "waitFor",
  "waitForSelector",
  "waitForURL",
  "waitForLoadState",
  "waitForResponse",
  "waitForRequest",
  "screenshot",
  "reload",
  "setInputFiles",
  "tap",
  "dragTo"
]);
const asyncMatchers = new Set([
  "toBeVisible",
  "toBeHidden",
  "toBeEnabled",
  "toBeDisabled",
  "toBeChecked",
  "toHaveText",
  "toContainText",
  "toHaveValue",
  "toHaveAttribute",
  "toHaveClass",
  "toHaveCount",
  "toHaveURL",
  "toHaveTitle",
  "toBeFocused",
  "toBeAttached",
  "toBeEditable",
  "toBeEmpty",
  "toHaveCSS",
  "toHaveId",
  "toHaveJSProperty",
  "toHaveScreenshot",
  "toPass"
]);
const locatorFactories = new Set([
  "locator",
  "getByRole",
  "getByText",
  "getByLabel",
  "getByPlaceholder",
  "getByAltText",
  "getByTitle",
  "getByTestId",
  "$",
  "click",
  "fill",
  "press",
  "check",
  "uncheck",
  "selectOption",
  "hover"
]);

function hash(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function scriptKind(filePath: string): ts.ScriptKind {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === ".tsx") return ts.ScriptKind.TSX;
  if (extension === ".jsx") return ts.ScriptKind.JSX;
  if (extension === ".js") return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function parse(filePath: string, source: string): ts.SourceFile {
  return ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(filePath)
  );
}

function propertyName(expression: ts.Expression): string | undefined {
  return ts.isPropertyAccessExpression(expression) ? expression.name.text : undefined;
}

function isExpectCall(expression: ts.Expression): boolean {
  if (!ts.isCallExpression(expression)) return false;
  if (ts.isIdentifier(expression.expression)) return expression.expression.text === "expect";
  if (!ts.isPropertyAccessExpression(expression.expression)) return false;
  if (!ts.isIdentifier(expression.expression.expression)) return false;
  return expression.expression.expression.text === "expect" && expression.expression.name.text === "soft";
}

function quote(value: string): string {
  return `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
}

function semanticLocator(receiver: string, selector: string): { code: string; description: string } | undefined {
  const trimmed = selector.trim();
  const testId = trimmed.match(/^\[data-test(?:-?id)?=["']([^"']+)["']\]$/);
  if (testId?.[1]) {
    return {
      code: `${receiver}.getByTestId(${quote(testId[1])})`,
      description: `Replace CSS selector with getByTestId(${quote(testId[1])})`
    };
  }
  const placeholder = trimmed.match(/^(?:input|textarea)?\[placeholder=["']([^"']+)["']\]$/);
  if (placeholder?.[1]) {
    return {
      code: `${receiver}.getByPlaceholder(${quote(placeholder[1])})`,
      description: `Replace CSS selector with getByPlaceholder(${quote(placeholder[1])})`
    };
  }
  const alt = trimmed.match(/^(?:img)?\[alt=["']([^"']+)["']\]$/);
  if (alt?.[1]) {
    return {
      code: `${receiver}.getByAltText(${quote(alt[1])})`,
      description: `Replace CSS selector with getByAltText(${quote(alt[1])})`
    };
  }
  const title = trimmed.match(/^\[title=["']([^"']+)["']\]$/);
  if (title?.[1]) {
    return {
      code: `${receiver}.getByTitle(${quote(title[1])})`,
      description: `Replace CSS selector with getByTitle(${quote(title[1])})`
    };
  }
  const roleText = trimmed.match(/^(button|a|h[1-6]):has-text\(["']([^"']+)["']\)$/);
  if (roleText?.[1] && roleText[2]) {
    const role = roleText[1] === "a" ? "link" : roleText[1].startsWith("h") ? "heading" : "button";
    return {
      code: `${receiver}.getByRole(${quote(role)}, { name: ${quote(roleText[2])} })`,
      description: `Replace CSS selector with getByRole(${quote(role)}, { name: ${quote(roleText[2])} })`
    };
  }
  const text = trimmed.match(/^text=["']?([^"']+)["']?$/);
  if (text?.[1]) {
    return {
      code: `${receiver}.getByText(${quote(text[1])})`,
      description: `Replace text selector with getByText(${quote(text[1])})`
    };
  }
  return undefined;
}

function location(sourceFile: ts.SourceFile, node: ts.Node): XrayAnomaly["location"] {
  const start = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  const end = sourceFile.getLineAndCharacterOfPosition(node.getEnd());
  return {
    line: start.line + 1,
    column: start.character + 1,
    endLine: end.line + 1,
    endColumn: end.character + 1
  };
}

function patch(
  anomalyId: string,
  targetId: string,
  edit: SourceEdit,
  ruleCode: string
): XrayPatch {
  return {
    id: `${anomalyId}-patch`,
    signature: `${ruleCode}:${edit.start}:${edit.end}:${edit.replacement}`,
    anomalyId,
    op: "replace-source-range",
    unitIndex: 0,
    targetId,
    arguments: {
      start: edit.start,
      end: edit.end,
      replacement: edit.replacement
    },
    rationale: edit.description
  };
}

function anomaly(
  sourceFile: ts.SourceFile,
  node: ts.Node,
  code: string,
  severity: XrayAnomaly["severity"],
  message: string,
  evidence: XrayAnomaly["evidence"],
  edit?: SourceEdit
): XrayAnomaly {
  const sourceLocation = location(sourceFile, node)!;
  const id = `${code}-${sourceLocation.line}-${sourceLocation.column}`;
  const targetId = node.kind === ts.SyntaxKind.SourceFile
    ? path.basename(sourceFile.fileName)
    : `${sourceLocation.line}:${sourceLocation.column}`;
  const result: XrayAnomaly = {
    id,
    code,
    severity,
    unitIndex: 0,
    targetIds: [targetId],
    message,
    evidence,
    location: sourceLocation,
    remediationHint: edit?.description ?? "Review the Playwright source and replace the unstable pattern with an explicit test boundary."
  };
  if (edit) result.suggestedPatches = [patch(id, targetId, edit, code)];
  return result;
}

function isFloatingCall(node: ts.CallExpression): boolean {
  let current: ts.Node = node;
  while (current.parent) {
    const parent = current.parent;
    if (ts.isAwaitExpression(parent) || ts.isReturnStatement(parent)) return false;
    if (ts.isExpressionStatement(parent)) return true;
    if (ts.isArrayLiteralExpression(parent) && ts.isCallExpression(parent.parent)) {
      const expression = parent.parent.expression;
      if (ts.isPropertyAccessExpression(expression) && expression.name.text === "all") return false;
    }
    if (ts.isPropertyAccessExpression(parent) && parent.expression === current) {
      current = parent;
      continue;
    }
    if (ts.isCallExpression(parent) && parent.expression === current) {
      current = parent;
      continue;
    }
    return false;
  }
  return false;
}

function isAsyncMatcherCall(node: ts.CallExpression): boolean {
  if (!ts.isPropertyAccessExpression(node.expression)) return false;
  if (!asyncMatchers.has(node.expression.name.text)) return false;
  return isExpectCall(node.expression.expression);
}

function callbackContainsAssertion(node: ts.Node): boolean {
  let found = false;
  function visit(current: ts.Node): void {
    if (found) return;
    if (ts.isCallExpression(current) && isExpectCall(current)) {
      found = true;
      return;
    }
    ts.forEachChild(current, visit);
  }
  visit(node);
  return found;
}

function isPlaywrightSpec(filePath: string): boolean {
  return /\.(?:spec|test)\.[jt]sx?$/i.test(filePath);
}

function statementAfterActionBeforeWait(sourceFile: ts.SourceFile, block: ts.Block): Array<ts.Node> {
  const findings: ts.Node[] = [];
  for (let index = 0; index < block.statements.length - 1; index += 1) {
    const current = block.statements[index]?.getText(sourceFile) ?? "";
    const next = block.statements[index + 1]?.getText(sourceFile) ?? "";
    if (/\.(?:click|press|submit)\s*\(/.test(current)
      && /\.waitForResponse\s*\(/.test(next)
      && !/Promise\.all/.test(next)) {
      findings.push(block.statements[index + 1]!);
    }
  }
  return findings;
}

export function extractPlaywrightMetricsFromSource(
  filePath: string,
  source: string
): PlaywrightMetrics {
  const sourceFile = parse(filePath, source);
  const metrics: PlaywrightMetrics = {
    testCount: 0,
    assertionCount: 0,
    skipCount: 0,
    sleepCount: 0,
    maxTimeoutMs: 0
  };

  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression) && node.expression.text === "test") metrics.testCount += 1;
      if (ts.isPropertyAccessExpression(node.expression)) {
        const receiver = node.expression.expression;
        const method = node.expression.name.text;
        if (ts.isIdentifier(receiver) && receiver.text === "test") {
          if (["skip", "only", "fixme"].includes(method)) {
            metrics.testCount += 1;
            metrics.skipCount += 1;
          }
          if (method === "setTimeout") {
            const value = node.arguments[0];
            if (value && ts.isNumericLiteral(value)) metrics.maxTimeoutMs = Math.max(metrics.maxTimeoutMs, Number(value.text));
          }
        }
        if (method === "waitForTimeout") metrics.sleepCount += 1;
      }
      if (isExpectCall(node)) metrics.assertionCount += 1;
    }
    if (ts.isPropertyAssignment(node)
      && ts.isIdentifier(node.name)
      && node.name.text === "timeout"
      && ts.isNumericLiteral(node.initializer)) {
      metrics.maxTimeoutMs = Math.max(metrics.maxTimeoutMs, Number(node.initializer.text));
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return metrics;
}

export function validatePlaywrightMutation(
  beforeSource: string,
  afterSource: string,
  options: PlaywrightScanOptions = {},
  filePath = "mutation.spec.ts"
): PlaywrightMutationGuard {
  const before = extractPlaywrightMetricsFromSource(filePath, beforeSource);
  const after = extractPlaywrightMetricsFromSource(filePath, afterSource);
  const violations: string[] = [];
  const maxAllowedTimeoutMs = options.maxAllowedTimeoutMs ?? 10_000;

  if (after.testCount < before.testCount) {
    violations.push(`Test count decreased (${before.testCount} -> ${after.testCount}).`);
  }
  if (after.assertionCount < before.assertionCount) {
    violations.push(`Assertion count decreased (${before.assertionCount} -> ${after.assertionCount}).`);
  }
  if (after.skipCount > before.skipCount) {
    violations.push(`Skip count increased (${before.skipCount} -> ${after.skipCount}).`);
  }
  if (after.sleepCount > before.sleepCount) {
    violations.push(`Sleep count increased (${before.sleepCount} -> ${after.sleepCount}).`);
  }
  if (after.maxTimeoutMs > before.maxTimeoutMs && after.maxTimeoutMs > maxAllowedTimeoutMs) {
    violations.push(`Timeout increased above the allowed threshold (${before.maxTimeoutMs}ms -> ${after.maxTimeoutMs}ms).`);
  }
  return { allowed: violations.length === 0, violations, before, after };
}

export function scanPlaywrightSource(
  filePath: string,
  source: string,
  options: PlaywrightScanOptions = {}
): { anomalies: XrayAnomaly[]; metrics: PlaywrightMetrics } {
  const sourceFile = parse(filePath, source);
  const anomalies: XrayAnomaly[] = [];
  const directLocators: ts.CallExpression[] = [];
  const maxAllowedTimeoutMs = options.maxAllowedTimeoutMs ?? 10_000;

  function visit(node: ts.Node): void {
    if (ts.isBlock(node)) {
      for (const race of statementAfterActionBeforeWait(sourceFile, node)) {
        anomalies.push(anomaly(
          sourceFile,
          race,
          "PW-010",
          "warning",
          "waitForResponse() starts after the triggering action and can miss the response.",
          { pattern: "action-before-waitForResponse" }
        ));
      }
    }

    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      const receiver = node.expression.expression;
      const receiverText = receiver.getText(sourceFile);

      if (method === "waitForTimeout") {
        anomalies.push(anomaly(
          sourceFile,
          node,
          "PW-001",
          "error",
          "Hardcoded waitForTimeout() creates timing-dependent tests.",
          { method, argument: node.arguments[0]?.getText(sourceFile) ?? null },
          {
            start: node.getStart(sourceFile),
            end: node.getEnd(),
            replacement: node.getText(sourceFile),
            description: "Replace the hardcoded wait with a web-first assertion or a specific response wait."
          }
        ));
        anomalies.at(-1)!.suggestedPatches = undefined;
      }

      if (method === "waitForLoadState" && node.arguments[0]
        && ts.isStringLiteral(node.arguments[0])
        && node.arguments[0].text === "networkidle") {
        anomalies.push(anomaly(
          sourceFile,
          node,
          "PW-008",
          "warning",
          "waitForLoadState('networkidle') is unsuitable for many SPA and streaming applications.",
          { state: "networkidle" }
        ));
      }

      if (["$", "$$", "$eval", "$$eval"].includes(method)) {
        const canRepair = method === "$" && node.arguments.length > 0;
        anomalies.push(anomaly(
          sourceFile,
          node,
          "PW-005",
          "warning",
          `Legacy ElementHandle API ${method}() lacks Locator auto-waiting semantics.`,
          { method, receiver: receiverText },
          canRepair ? {
            start: node.getStart(sourceFile),
            end: node.getEnd(),
            replacement: `${receiverText}.locator(${node.arguments.map((item) => item.getText(sourceFile)).join(", ")})`,
            description: "Replace page.$() with page.locator()"
          } : undefined
        ));
      }

      if (method === "locator" && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
        const selector = node.arguments[0].text;
        const semantic = semanticLocator(receiverText, selector);
        const brittle = selector.includes(":nth-child")
          || selector.includes(":nth-of-type")
          || selector.startsWith("//")
          || selector.startsWith("xpath=")
          || /(?:^|\s|>)\w+\s*>\s*\w+\s*>\s*\w+/.test(selector)
          || /\.(?:css|sc|emotion)-[A-Za-z0-9_-]+/.test(selector);
        if (semantic || brittle) {
          anomalies.push(anomaly(
            sourceFile,
            node,
            "PW-002",
            "warning",
            semantic
              ? `Prefer a semantic locator over raw selector ${JSON.stringify(selector)}.`
              : `Brittle selector ${JSON.stringify(selector)} is coupled to DOM structure.`,
            { selector, semantic: Boolean(semantic) },
            semantic ? {
              start: node.getStart(sourceFile),
              end: node.getEnd(),
              replacement: semantic.code,
              description: semantic.description
            } : undefined
          ));
        }
      }

      if (isPlaywrightSpec(sourceFile.fileName) && locatorFactories.has(method)) {
        directLocators.push(node);
      }

      if (ts.isIdentifier(receiver) && receiver.text === "test"
        && ["skip", "only", "fixme"].includes(method)) {
        anomalies.push(anomaly(
          sourceFile,
          node,
          "PW-006",
          "error",
          `test.${method}() can silently disable or isolate verification.`,
          { modifier: method },
          {
            start: node.expression.name.getStart(sourceFile) - 1,
            end: node.expression.name.getEnd(),
            replacement: "",
            description: `Remove .${method}`
          }
        ));
      }

      if (ts.isIdentifier(receiver) && receiver.text === "test" && method === "setTimeout") {
        const value = node.arguments[0];
        if (value && ts.isNumericLiteral(value) && Number(value.text) > maxAllowedTimeoutMs) {
          anomalies.push(anomaly(
            sourceFile,
            value,
            "PW-011",
            "warning",
            `Explicit test timeout ${value.text}ms exceeds ${maxAllowedTimeoutMs}ms.`,
            { timeoutMs: Number(value.text), maxAllowedTimeoutMs }
          ));
        }
      }

      for (const argument of node.arguments) {
        if (!ts.isObjectLiteralExpression(argument)) continue;
        for (const property of argument.properties) {
          if (ts.isPropertyAssignment(property)
            && ts.isIdentifier(property.name)
            && property.name.text === "timeout"
            && ts.isNumericLiteral(property.initializer)
            && Number(property.initializer.text) > maxAllowedTimeoutMs) {
            anomalies.push(anomaly(
              sourceFile,
              property,
              "PW-011",
              "warning",
              `Explicit action or assertion timeout ${property.initializer.text}ms exceeds ${maxAllowedTimeoutMs}ms.`,
              { timeoutMs: Number(property.initializer.text), maxAllowedTimeoutMs }
            ));
          }
        }
      }

      const softAssertion = isAsyncMatcherCall(node)
        && ts.isCallExpression(node.expression.expression)
        && ts.isPropertyAccessExpression(node.expression.expression.expression)
        && node.expression.expression.expression.name.text === "soft";
      if ((asyncMethods.has(method) || isAsyncMatcherCall(node)) && isFloatingCall(node)) {
        anomalies.push(anomaly(
          sourceFile,
          node,
          softAssertion ? "PW-010" : "PW-003",
          "error",
          `Missing await before ${softAssertion ? "soft assertion" : "Playwright call"} ${method}().`,
          { method, softAssertion },
          {
            start: node.getStart(sourceFile),
            end: node.getStart(sourceFile),
            replacement: "await ",
            description: "Insert await before the asynchronous Playwright call"
          }
        ));
      }

      if ((method === "toBe" || method === "toEqual")
        && ts.isCallExpression(node.expression.expression)
        && isExpectCall(node.expression.expression)) {
        const expected = node.arguments[0];
        const expectArgument = node.expression.expression.arguments[0];
        if (expectArgument && ts.isAwaitExpression(expectArgument)
          && ts.isCallExpression(expectArgument.expression)
          && ts.isPropertyAccessExpression(expectArgument.expression.expression)) {
          const inner = expectArgument.expression;
          const innerExpression = inner.expression as ts.PropertyAccessExpression;
          const locator = innerExpression.expression.getText(sourceFile);
          const innerMethod = innerExpression.name.text;
          let replacement: string | undefined;
          if (innerMethod === "isVisible") {
            replacement = `await expect(${locator}).${expected?.kind === ts.SyntaxKind.FalseKeyword ? "toBeHidden" : "toBeVisible"}()`;
          } else if ((innerMethod === "textContent" || innerMethod === "innerText") && expected) {
            replacement = `await expect(${locator}).toHaveText(${expected.getText(sourceFile)})`;
          } else if (innerMethod === "inputValue" && expected) {
            replacement = `await expect(${locator}).toHaveValue(${expected.getText(sourceFile)})`;
          }
          if (replacement) {
            anomalies.push(anomaly(
              sourceFile,
              node,
              "PW-004",
              "error",
              `expect(await locator.${innerMethod}()) is a non-retrying assertion.`,
              { method: innerMethod, expected: expected?.getText(sourceFile) ?? null },
              {
                start: node.getStart(sourceFile),
                end: node.getEnd(),
                replacement,
                description: "Convert to a web-first Playwright assertion"
              }
            ));
          }
        }
      }

      if ((method === "toBe" || method === "toEqual")
        && ts.isCallExpression(node.expression.expression)
        && isExpectCall(node.expression.expression)) {
        const actual = node.expression.expression.arguments[0]?.getText(sourceFile);
        const expected = node.arguments[0]?.getText(sourceFile);
        if (actual && actual === expected && ["true", "false", "1"].includes(actual)) {
          anomalies.push(anomaly(
            sourceFile,
            node,
            "PW-007",
            "error",
            `expect(${actual}).${method}(${expected}) is tautological and verifies no behavior.`,
            { actual, expected }
          ));
        }
      }
    }

    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "test") {
      const callback = node.arguments.find((argument) => ts.isArrowFunction(argument) || ts.isFunctionExpression(argument));
      if (callback && !callbackContainsAssertion(callback)) {
        anomalies.push(anomaly(
          sourceFile,
          node,
          "PW-007",
          "error",
          "Test block contains no expect() assertion.",
          { callbackKind: ts.SyntaxKind[callback.kind] }
        ));
      }
    }

    ts.forEachChild(node, visit);
  }
  visit(sourceFile);

  const maxDirectLocatorsInSpec = options.maxDirectLocatorsInSpec ?? 3;
  if (directLocators.length > maxDirectLocatorsInSpec) {
    anomalies.push(anomaly(
      sourceFile,
      directLocators[maxDirectLocatorsInSpec]!,
      "PW-009",
      "warning",
      `Spec file contains ${directLocators.length} direct locator queries; the configured limit is ${maxDirectLocatorsInSpec}.`,
      { directLocatorCount: directLocators.length, maxDirectLocatorsInSpec }
    ));
  }

  anomalies.sort((left, right) => {
    const line = (left.location?.line ?? 0) - (right.location?.line ?? 0);
    if (line !== 0) return line;
    return (left.location?.column ?? 0) - (right.location?.column ?? 0);
  });
  return { anomalies, metrics: extractPlaywrightMetricsFromSource(filePath, source) };
}

function units(filePath: string): ArtifactUnit[] {
  return [{
    index: 0,
    name: path.basename(filePath),
    hidden: false,
    sourcePath: filePath,
    shapes: []
  }];
}

export async function scanPlaywright(
  filePath: string,
  options: PlaywrightScanOptions = {}
): Promise<ScanResult> {
  const absolute = path.resolve(filePath);
  if (!supportedExtensions.has(path.extname(absolute).toLowerCase())) {
    throw new Error(`Unsupported Playwright test format: ${path.extname(absolute) || "(none)"}`);
  }
  const information = await stat(absolute);
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  if (information.size > maxBytes) throw new Error(`Test file exceeds maxBytes (${information.size} > ${maxBytes}).`);
  const bytes = await readFile(absolute);
  const source = bytes.toString("utf8");
  const { anomalies, metrics } = scanPlaywrightSource(absolute, source, options);
  const targetHash = hash(bytes);
  return {
    schemaVersion: "1.0.0",
    scanId: `playwright-xray-${targetHash.slice(0, 16)}`,
    domain: "playwright-tests",
    provider: "playwright-xray",
    targetPath: absolute,
    targetHash,
    scannedAt: new Date().toISOString(),
    summary: {
      targetCount: 1,
      errorCount: anomalies.filter((item) => item.severity === "error").length,
      warningCount: anomalies.filter((item) => item.severity === "warning").length,
      infoCount: anomalies.filter((item) => item.severity === "info").length
    },
    units: units(absolute),
    anomalies: anomalies.map((item) => ({
      ...item,
      evidence: {
        ...item.evidence,
        testCount: metrics.testCount,
        assertionCount: metrics.assertionCount,
        skipCount: metrics.skipCount,
        sleepCount: metrics.sleepCount,
        maxTimeoutMs: metrics.maxTimeoutMs
      }
    }))
  };
}

function parseEdits(source: string, scan: ScanResult): SourceEdit[] {
  const edits: SourceEdit[] = [];
  for (const finding of scan.anomalies) {
    for (const candidate of finding.suggestedPatches ?? []) {
      const start = candidate.arguments.start;
      const end = candidate.arguments.end;
      const replacement = candidate.arguments.replacement;
      if (typeof start !== "number" || typeof end !== "number" || typeof replacement !== "string") continue;
      if (start < 0 || end < start || end > source.length) continue;
      edits.push({ start, end, replacement, description: candidate.rationale });
    }
  }
  const unique = new Map<string, SourceEdit>();
  for (const edit of edits) unique.set(`${edit.start}:${edit.end}:${edit.replacement}`, edit);
  return [...unique.values()];
}

export function applySourceEditsWithActions(
  source: string,
  edits: SourceEdit[]
): { source: string; applied: SourceEdit[] } {
  const sorted = [...edits].sort((left, right) => right.start - left.start || right.end - left.end);
  let result = source;
  let nextBoundary = Number.POSITIVE_INFINITY;
  const applied: SourceEdit[] = [];
  for (const edit of sorted) {
    if (edit.end > nextBoundary) continue;
    result = result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
    nextBoundary = edit.start;
    applied.push(edit);
  }
  return { source: result, applied: applied.reverse() };
}

export function applySourceEdits(source: string, edits: SourceEdit[]): string {
  return applySourceEditsWithActions(source, edits).source;
}

function introducedErrors(before: ScanResult, after: ScanResult): XrayAnomaly[] {
  const available = new Map<string, number>();
  for (const item of before.anomalies.filter((value) => value.severity === "error")) {
    const key = `${item.code}\u0000${item.message}`;
    available.set(key, (available.get(key) ?? 0) + 1);
  }
  const introduced: XrayAnomaly[] = [];
  for (const item of after.anomalies.filter((value) => value.severity === "error")) {
    const key = `${item.code}\u0000${item.message}`;
    const count = available.get(key) ?? 0;
    if (count > 0) available.set(key, count - 1);
    else introduced.push(item);
  }
  return introduced;
}

export async function repairPlaywright(
  filePath: string,
  options: PlaywrightScanOptions = {}
): Promise<PlaywrightRepairResult> {
  const absolute = path.resolve(filePath);
  const before = await scanPlaywright(absolute, options);
  const bytes = await readFile(absolute);
  if (hash(bytes) !== before.targetHash) {
    throw new Error("The Playwright test file changed between scan and repair; no repair was applied.");
  }
  const source = bytes.toString("utf8");
  const edits = parseEdits(source, before);
  const { source: updated, applied } = applySourceEditsWithActions(source, edits);
  const guard = validatePlaywrightMutation(source, updated, options, absolute);
  if (!guard.allowed || updated === source) {
    return { before, after: before, modified: false, actions: [], guard };
  }

  await writeFile(absolute, updated, "utf8");
  try {
    const after = await scanPlaywright(absolute, options);
    const regressions = introducedErrors(before, after);
    if (regressions.length > 0 || after.summary.errorCount > before.summary.errorCount) {
      await writeFile(absolute, source, "utf8");
      const restored = await scanPlaywright(absolute, options);
      return {
        before,
        after: restored,
        modified: false,
        actions: [],
        guard: {
          ...guard,
          allowed: false,
          violations: [...guard.violations, `Repair verification introduced ${regressions.length} error(s).`]
        }
      };
    }
    return {
      before,
      after,
      modified: true,
      actions: applied.map((edit) => edit.description),
      guard
    };
  } catch (error: unknown) {
    await writeFile(absolute, source, "utf8");
    throw error;
  }
}
