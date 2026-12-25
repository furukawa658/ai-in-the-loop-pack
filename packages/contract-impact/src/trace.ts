import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import {
  stageResult,
  type ContractChange,
  type FieldShape,
  type FormControl,
  type ImpactCertainty,
  type ImpactStage,
  type ImpactStatus,
  type StageResult,
  type Unresolved
} from "@ai-in-the-loop/xray-core";
import { extractHtmlControls, type HtmlControl } from "../../a11y-xray/src/form-controls.js";
import { diffOpenApiFiles } from "../../openapi-xray/src/impact.js";
import { extractJsxControls } from "../../typescript-xray/src/form-controls.js";
import { loadProject } from "../../typescript-xray/src/project.js";
import { traceSchemaUsage, type SchemaTrace, type SchemaUsage } from "../../typescript-xray/src/schema-usage.js";
import { observeControl, type ScreenObservation } from "../../ui-xray/src/impact.js";
import type { UiScanDto } from "../../ui-xray/src/types.js";
import { analyzeZod, matchZodSchemas, type ContractShapes, type ZodTarget } from "../../zod-xray/src/impact.js";

export interface UiTarget extends FormControl {
  certainty: ImpactCertainty;
  link: "schema_usage_file" | "name_only";
  checks: {
    inputType: { expected?: string[]; actual: string; matches?: boolean };
    required: { contract?: boolean; control: boolean; indicator: boolean };
    errorAssociation: string[];
    options?: { missing: string[]; extra: string[] };
  };
  screen: ScreenObservation;
}

export interface A11yTarget {
  findingId: string;
  code: string;
  severity: string;
  file: string;
  line: number;
  selector: string;
}

export interface ChangeImpact {
  change: ContractChange;
  zod: StageResult<ZodTarget>;
  typescript: StageResult<SchemaUsage>;
  ui: StageResult<UiTarget>;
  a11y: StageResult<A11yTarget>;
}

export interface OpenItem {
  changeId: string;
  stage: ImpactStage;
  status: ImpactStatus;
  reasons: string[];
}

export interface ImpactReport {
  schemaVersion: "1.0.0";
  base: string;
  head: string;
  project: string;
  changes: ChangeImpact[];
  openItems: OpenItem[];
  boundaries: string[];
}

export interface TraceOptions {
  base: string;
  head: string;
  project: string;
  html?: string[];
  uiScan?: string;
}

const BOUNDARIES = [
  "Only components.schemas are traced; other operation changes are listed as unmatchable.",
  "Matches are static evidence. Dynamic construction and runtime lookups are not resolved.",
  "A selector or accessible-name match does not prove that a screen is the affected one.",
  "Automated accessibility findings do not establish WCAG conformance."
];

const TYPE_CONTROLS: Record<string, string[]> = {
  email: ["email"], uri: ["url"], date: ["date"], "date-time": ["datetime-local"], password: ["password"]
};

const SKIPPED_DIRECTORIES = new Set([".git", "node_modules", "dist", "dist-ts", "build", "out", "coverage", "target", "vendor"]);
const INCOMPLETE = /^(?:Skipped oversized|Unreadable|Invalid|Workspace import)/;

// Files that may hold form controls but are not parsed here; HTML or script without controls is ignored.
async function unanalyzedSources(root: string, supplied: Set<string>): Promise<{ screens: string[]; zod: string[] }> {
  const screens: string[] = [];
  const zod: string[] = [];
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) await walk(full);
        continue;
      }
      if (!entry.isFile() || !/\.(?:jsx?|mjs|cjs|vue|svelte|html?)$/i.test(entry.name)) continue;
      const text = await readFile(full, "utf8");
      const relative = path.relative(root, full).split(path.sep).join("/");
      if (!/\.[mc]?js$/i.test(entry.name) && !supplied.has(full) && /<(?:input|select|textarea)\b|<[A-Z]\w*Field\b/.test(text)) screens.push(relative);
      if (/\.(?:jsx?|mjs|cjs)$/i.test(entry.name) && /from\s+["']zod|require\(["']zod/.test(text)) zod.push(relative);
    }
  };
  await walk(root);
  return { screens: screens.sort(), zod: zod.sort() };
}

const fieldPath = (name: string): string => name.replace(/\[([^\]]*)\]/g, ".$1").replace(/\.\d*(?=\.|$)/g, "");

function expectedControls(shape: FieldShape | undefined): string[] | undefined {
  if (!shape) return undefined;
  if (shape.enum) return ["select", "radio"];
  if (shape.type === "boolean") return ["checkbox", "radio", "select"];
  if (shape.type === "integer" || shape.type === "number") return ["number", "range"];
  if (shape.type === "string") return TYPE_CONTROLS[shape.format ?? ""] ?? ["text", "textarea", "password", "tel", "search", "email", "url"];
  if (shape.type.startsWith("array<")) return ["select", "checkbox"];
  return undefined;
}

async function readScan(file: string): Promise<UiScanDto> {
  const value = JSON.parse(await readFile(file, "utf8")) as UiScanDto;
  if (!value || typeof value.window_title !== "string" || !Array.isArray(value.elements)
    || value.elements.some((item) => !item || typeof item.name !== "string" || typeof item.role !== "string")) {
    throw new Error("IMPACT_UI_SCAN: the file is not a UI-X-RAY scan result.");
  }
  return value;
}

export async function traceContractImpact(options: TraceOptions): Promise<ImpactReport> {
  const directory = path.resolve(options.project);
  if (!(await stat(directory)).isDirectory()) throw new Error("IMPACT_PROJECT: --project must be a directory.");
  const diff = await diffOpenApiFiles(options.base, options.head);
  const project = loadProject(directory);
  const sources = [...project.files.values()].filter((entry) => !entry.isTest).map((entry) => ({ file: entry.relative, text: entry.text }));
  const others = await unanalyzedSources(directory, new Set((options.html ?? []).map((file) => path.resolve(file))));
  const byRelative = new Map([...project.files.values()].map((entry) => [entry.relative, entry.file]));
  const { schemas, blindSpots } = analyzeZod(sources, (specifier, from) => {
    const resolved = project.resolve(specifier, byRelative.get(from)!);
    return resolved ? project.files.get(resolved)?.relative : undefined;
  });
  blindSpots.push(...others.zod.map((file) => ({ reason: `${file}: JavaScript schemas are not analyzed` })));
  const scan = options.uiScan ? await readScan(path.resolve(options.uiScan)) : undefined;

  const boundaries = [...BOUNDARIES, ...project.limitations];
  const htmlControls: HtmlControl[] = [];
  for (const file of options.html ?? []) {
    const resolved = path.resolve(file);
    const extracted = await extractHtmlControls(resolved, path.relative(directory, resolved).split(path.sep).join("/"));
    htmlControls.push(...extracted.controls);
    for (const note of extracted.boundaries) if (!boundaries.includes(note)) boundaries.push(note);
  }
  const jsxControls = extractJsxControls(project);
  const controls: Array<FormControl | HtmlControl> = [...jsxControls, ...htmlControls];
  const hasScreens = (options.html?.length ?? 0) > 0 || [...project.files.values()].some((entry) => entry.relative.endsWith(".tsx") && !entry.isTest);

  const traces = new Map<string, SchemaTrace>();
  const trace = (target: ZodTarget, field: string | undefined): SchemaTrace => {
    const key = `${target.schemaId}:${field ?? ""}`;
    let result = traces.get(key);
    if (!result) {
      result = traceSchemaUsage(project, { id: target.schemaId, file: target.file, name: target.name }, field);
      traces.set(key, result);
    }
    return result;
  };

  const incomplete = (): Unresolved[] => project.limitations.filter((item) => INCOMPLETE.test(item)).slice(0, 5).map((reason) => ({ reason: `analysis was incomplete: ${reason}` }));
  const versionsOf = (schema: string): ContractShapes[] => [diff.before, diff.after]
    .flatMap((side) => Object.hasOwn(side, schema) ? [side[schema]!] : []);

  const changes = diff.changes.map((change): ChangeImpact => {
    const matched = matchZodSchemas(change, versionsOf, schemas, blindSpots);
    const zod = matched.targets.length > 0 ? matched : stageResult(matched.targets, [...matched.unresolved, ...incomplete()]);

    const found = zod.targets.map((target) => trace(target, target.field?.name));
    const usages = [...new Map(found.flatMap((item) => item.usages)
      .map((usage) => [`${usage.kind}:${usage.span.file}:${usage.span.line}:${usage.symbolId}`, usage])).values()];
    const usageGaps: Unresolved[] = [...new Map(found.flatMap((item) => item.unresolved)
      .map((item) => [`${item.span?.file}:${item.span?.line}:${item.reason}`, item])).values()];
    if (zod.status === "unmatchable") usageGaps.push({ reason: "the Zod schema is undecided, so usages cannot be traced" });
    if (usages.length === 0) usageGaps.push(...incomplete());
    const typescript = stageResult(usages, usageGaps);

    const linked = new Set(found.flatMap((item) => item.files));
    const uiGaps: Unresolved[] = [];
    const targets: UiTarget[] = [];
    if (change.property === undefined) uiGaps.push({ reason: "schema-level change; there is no single input field to match" });
    else if (!hasScreens) uiGaps.push({ reason: "no screen source was found or supplied (.tsx or --html)" });
    else {
      const shape = change.after;
      const paths = new Set([change.property, ...(change.usedBy ?? []).map((item) => item.property)]);
      for (const control of controls) {
        if (control.field === undefined || !paths.has(fieldPath(control.field))) {
          if (control.field === undefined && control.dynamic && linked.has(control.file)) {
            uiGaps.push({ reason: `${control.dynamic}: ${control.tag} in a file that uses the schema`, span: { file: control.file, line: control.line, column: control.column } });
          }
          continue;
        }
        const actual = control.tag === "input" ? control.inputType ?? "computed" : control.tag;
        const expected = expectedControls(shape);
        const siblings = controls.filter((other) => other.file === control.file && other.field === control.field && other.inputType === "radio");
        const offered = control.inputType === "radio" ? siblings.flatMap((other) => other.options ?? []) : control.options;
        const comparable = shape?.enum && offered && !control.dynamicOptions;
        const { findings: _findings, ...plain } = control as HtmlControl;
        targets.push({
          ...plain,
          certainty: "candidate",
          link: linked.has(control.file) ? "schema_usage_file" : "name_only",
          checks: {
            inputType: { ...(expected ? { expected } : {}), actual, ...(expected && actual !== "computed" ? { matches: expected.includes(actual) } : {}) },
            required: { ...(shape ? { contract: shape.required } : {}), control: control.required, indicator: control.requiredIndicator },
            errorAssociation: control.errorAssociation,
            ...(comparable ? { options: { missing: shape.enum!.filter((item) => !offered.includes(item)), extra: offered.filter((item) => item !== "" && !shape.enum!.includes(item)) } } : {})
          },
          screen: observeControl(control, scan)
        });
        if (control.dynamic) uiGaps.push({ reason: control.dynamic, span: { file: control.file, line: control.line, column: control.column } });
      }
    }
    // With no target, anything that was not read could still be the affected screen.
    if (change.property !== undefined && targets.length === 0) {
      for (const control of controls) {
        if (control.field === undefined && control.dynamic && !linked.has(control.file)) {
          uiGaps.push({ reason: `${control.dynamic}: ${control.tag}`, span: { file: control.file, line: control.line, column: control.column } });
        }
      }
      if (others.screens.length > 0) uiGaps.push({ reason: `screen files were not analyzed: ${others.screens.slice(0, 5).join(", ")}` });
      uiGaps.push(...incomplete());
    }
    const ui = stageResult(targets, uiGaps);

    const a11yTargets: A11yTarget[] = [];
    const a11yGaps: Unresolved[] = [];
    for (const target of targets) {
      const html = htmlControls.find((control) => control.file === target.file && control.line === target.line && control.column === target.column);
      if (!html) {
        a11yGaps.push({ reason: "TSX source is not rendered; run A11Y-X-RAY on the rendered page", span: { file: target.file, line: target.line, column: target.column } });
        continue;
      }
      for (const finding of html.findings) {
        a11yTargets.push({ findingId: finding.id, code: finding.code, severity: finding.severity, file: html.file, line: html.line, selector: html.selector });
      }
    }
    if (ui.status === "unmatchable") a11yGaps.push({ reason: "the screen control is undecided, so accessibility findings cannot be assigned" });
    const a11y = stageResult(a11yTargets, a11yGaps);

    return { change, zod, typescript, ui, a11y };
  });

  const openItems: OpenItem[] = [];
  if (diff.unresolved.length > 0) {
    openItems.push({ changeId: "contract", stage: "openapi", status: "unmatchable", reasons: diff.unresolved.map((item) => item.span ? `${item.reason} (line ${item.span.line})` : item.reason) });
  }
  for (const impact of changes) {
    for (const stage of ["zod", "typescript", "ui", "a11y"] as const) {
      const result = impact[stage];
      if (result.status === "matched" && result.unresolved.length === 0) continue;
      openItems.push({
        changeId: impact.change.id,
        stage,
        status: result.status,
        reasons: result.unresolved.map((item) => item.span ? `${item.reason} (${item.span.file}:${item.span.line})` : item.reason)
      });
    }
  }

  return {
    schemaVersion: "1.0.0",
    base: path.resolve(options.base),
    head: path.resolve(options.head),
    project: directory,
    changes,
    openItems,
    boundaries
  };
}
