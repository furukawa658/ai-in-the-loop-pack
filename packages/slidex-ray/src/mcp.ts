import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { diffScanResults, type ScanResult, type XrayPatchSet } from "@ai-in-the-loop/xray-core";
import {
  buildPatches,
  compactDiff,
  compactJson,
  compactLifecycle,
  compactScan,
  parseDetail,
  selectShapes,
  type InlinePatch
} from "./agent-output.js";
import {
  applySlidePatchSet,
  createRepairPatchSet,
  createSafeMarginPatchSet,
  defaultSlideSnapshotPath,
  isRepairableAnomaly,
  rollbackSlidePatch,
  type SafeMargin,
  type SlidePatchApplyResult
} from "./patch.js";
import { assertCompatibleScans, parseQualityProfile, scanPptx, scanQualityProfile, type SlidexScanResult } from "./scanner.js";
import { analyzeRenderedSlides } from "./visual.js";


const DEFAULT_MARGIN: SafeMargin = { left: 0.05, right: 0.05, top: 0.06, bottom: 0.07 };
const DEFAULT_MAX_ANOMALIES = 30;
const SERVER_VERSION = "0.9.0";

const INSTRUCTIONS = [
  `SLIDEX-RAY v${SERVER_VERSION}. Core loop: slidex_scan -> inspect findings -> deterministic slidex_plan_patch or agent rewrite -> slidex_apply_patch -> rescan and slidex_diff_scans.`,
  "Never paste full report JSON; pass reportPath between tools and request only anomalous shapes.",
  "slidex_scan auto-discovers slidex.config.json and records configPath/configHash. Never diff reports with mismatched profile or configHash.",
  "Repair lane A handles patchable findings such as geometry and FONT_FAMILY_NOT_ALLOWED through replace_font_family. Repair lane B handles agent-rewrite-required findings: read textBudget and textHash, rewrite concisely, and apply replace_text with expectedTextHash.",
  "Stop on stale hashes, grouped shapes, table/chart structural ambiguity, semantic uncertainty, regressions, or rollback."
].join(" ");

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

function send(payload: unknown): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

async function listPptxFiles(root: string): Promise<string[]> {
  const output: string[] = [];
  async function visit(directory: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "dist") {
        continue;
      }
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(fullPath);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".pptx")) {
        output.push(fullPath);
      }
    }
  }
  await visit(root);
  return output.sort();
}

const DETAIL_PROPERTY = {
  type: "string",
  enum: ["summary", "anomalies", "full"],
  default: "summary",
  description: "summary: counts and short findings. anomalies: adds evidence. full: entire shape tree (large)."
};

const PROFILE_PROPERTY = {
  type: "string",
  enum: ["presentation", "plan", "partial"],
  default: "presentation",
  description: "presentation: projected slides. plan: dense delivery documents. partial: blocking checks for a focused edit."
};

const PATCH_PROPERTIES = {
  baseReportPath: { type: "string", description: "reportPath returned by slidex_scan." },
  patchSetPath: { type: "string", description: "Patch set file, e.g. from slidex_plan_patch. Omit when passing patches." },
  patches: {
    type: "array",
    description: "Inline bounded patches, including replace_text and replace_font_family. Semantic rewrites still require agent review.",
    items: {
      type: "object",
      required: ["op", "unitIndex", "targetId", "arguments"],
      properties: {
        op: { type: "string" },
        unitIndex: { type: "number" },
        targetId: { type: "string" },
        arguments: { type: "object" },
        anomalyId: { type: "string" }
      }
    }
  },
  snapshotPath: { type: "string" }
};

function toolDefinitions(): unknown[] {
  return [
    {
      name: "slidex_scan",
      description: "Scan a PPTX for clipping, overlap, safe-margin and text-overflow defects. Returns compact findings and saves the full report to reportPath for follow-up tools.",
      inputSchema: {
        type: "object",
        required: ["filePath"],
        properties: {
          filePath: { type: "string" },
          includeHidden: { type: "boolean", default: true },
          profile: PROFILE_PROPERTY,
          detail: DETAIL_PROPERTY,
          maxAnomalies: { type: "number", default: DEFAULT_MAX_ANOMALIES, minimum: 1, maximum: 500 },
          configPath: { type: "string", description: "Explicit slidex.config.json. Omit to search parent directories." },
          reportPath: { type: "string", description: "Where to save the full report. Default: .slidex/ next to the deck." }
        }
      }
    },
    {
      name: "slidex_scan_workspace",
      description: "Find PPTX files below a root and return one-line-per-file counts. Full reports are saved; use slidex_scan on a file for findings.",
      inputSchema: {
        type: "object",
        properties: {
          workspaceRoot: { type: "string" },
          profile: PROFILE_PROPERTY,
          configPath: { type: "string", description: "Explicit shared config for every scanned PPTX; omit for per-file parent discovery." },
          maxFiles: { type: "number", default: 20, minimum: 1, maximum: 100 }
        }
      }
    },
    {
      name: "slidex_scan_visual",
      description: "Analyze local rendered PNG slides for color distribution, palette contrast, and color-vision distinction risks. No image is uploaded or modified.",
      inputSchema: {
        type: "object",
        required: ["imagePaths"],
        properties: {
          imagePaths: { type: "array", minItems: 1, maxItems: 500, items: { type: "string" } },
          reportPath: { type: "string", description: "Optional path for the full visual report." }
        }
      }
    },
    {
      name: "slidex_get_shapes",
      description: "Read shapes (box, trimmed text, metrics) of one slide from a saved report. Use after slidex_scan to inspect only the affected slide.",
      inputSchema: {
        type: "object",
        required: ["reportPath", "slide"],
        properties: {
          reportPath: { type: "string" },
          slide: { type: "number", description: "Slide index from a finding's slide field." },
          targetIds: { type: "array", items: { type: "string" } },
          limit: { type: "number", default: 40, minimum: 1, maximum: 500 }
        }
      }
    },
    {
      name: "slidex_diff_scans",
      description: "Compare two saved scan reports and list resolved, persisted, and regressed findings.",
      inputSchema: {
        type: "object",
        required: ["baseReportPath", "targetReportPath"],
        properties: {
          baseReportPath: { type: "string" },
          targetReportPath: { type: "string" }
        }
      }
    },
    {
      name: "slidex_plan_patch",
      description: "Draft bounded repair patches for safe-margin, font, style, chart, and table findings. Semantic or unsupported findings are listed as skipped.",
      inputSchema: {
        type: "object",
        required: ["reportPath"],
        properties: {
          reportPath: { type: "string" },
          anomalyIds: { type: "array", items: { type: "string" }, description: "Default: every finding with a deterministic repair policy." },
          safeMargin: { type: "object", description: "Normalized left/right/top/bottom margins." }
        }
      }
    },
    {
      name: "slidex_apply_patch",
      description: "Validate and apply bounded patches (patchSetPath or inline patches), rescan, and roll back on regression. Returns a compact verification and applyResultPath.",
      inputSchema: {
        type: "object",
        required: ["baseReportPath"],
        properties: PATCH_PROPERTIES
      }
    },
    {
      name: "slidex_rollback",
      description: "Restore the deck from the snapshot of an applied patch.",
      inputSchema: {
        type: "object",
        required: ["applyResultPath"],
        properties: {
          applyResultPath: { type: "string", description: "applyResultPath returned by slidex_apply_patch." }
        }
      }
    },
    {
      name: "slidex_heal",
      description: "Run one bounded patch, rescan, and rollback cycle (same inputs as slidex_apply_patch).",
      inputSchema: {
        type: "object",
        required: ["baseReportPath"],
        properties: { ...PATCH_PROPERTIES, maxAttempts: { type: "number", const: 1, default: 1 } }
      }
    }
  ];
}

async function readJson<T>(reportPath: string): Promise<T> {
  return JSON.parse(await readFile(path.resolve(reportPath), "utf8")) as T;
}

async function writeJson(filePath: string, value: unknown): Promise<string> {
  const resolved = path.resolve(filePath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, compactJson(value), "utf8");
  return resolved;
}

function defaultReportPath(scan: ScanResult): string {
  const target = path.resolve(scan.targetPath);
  const profile = (scan as ScanResult & { profile?: string }).profile ?? "presentation";
  const profileSuffix = profile === "presentation" ? "" : `.${profile}`;
  return path.join(
    path.dirname(target),
    ".slidex",
    `${path.basename(target)}.${scan.targetHash.slice(0, 12)}${profileSuffix}.scan.json`
  );
}

async function scanAndSave(
  filePath: string,
  includeHidden: boolean,
  profile: string | undefined,
  reportPath?: string,
  configPath?: string
): Promise<{ scan: ScanResult; reportPath: string }> {
  const scan = await scanPptx(filePath, {
    includeHidden,
    ...(profile ? { profile: parseQualityProfile(profile) } : {}),
    ...(configPath ? { configPath } : {})
  });
  return { scan, reportPath: await writeJson(reportPath ?? defaultReportPath(scan), scan) };
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === "number" ? Math.max(min, Math.min(max, Math.trunc(value))) : fallback;
}

async function planPatchTool(argumentsValue: Record<string, unknown>): Promise<unknown> {
  const reportPath = String(argumentsValue.reportPath ?? "");
  if (!reportPath) {
    throw new Error("reportPath is required.");
  }
  const scan = await readJson<ScanResult>(reportPath);
  const requested = Array.isArray(argumentsValue.anomalyIds) ? argumentsValue.anomalyIds.map(String) : undefined;
  const margin = {
    ...((scan as Partial<SlidexScanResult>).safeMargin ?? DEFAULT_MARGIN),
    ...((argumentsValue.safeMargin ?? {}) as Partial<SafeMargin>)
  };
  const candidates = scan.anomalies.filter((anomaly) => requested ? requested.includes(anomaly.id) : isRepairableAnomaly(anomaly.code));
  const patches: XrayPatchSet["patches"] = [];
  const skipped: { id: string; reason: string }[] = [];
  const signatures = new Set<string>();
  for (const anomaly of candidates) {
    try {
      const planned = anomaly.code === "SAFE_MARGIN_VIOLATION"
        ? createSafeMarginPatchSet(scan, anomaly.id, margin).patches
        : createRepairPatchSet(scan, anomaly.id).patches;
      if (planned.some((patch) => signatures.has(patch.signature))) {
        skipped.push({ id: anomaly.id, reason: "The target and operation are already covered by another patch." });
        continue;
      }
      for (const patch of planned) {
        signatures.add(patch.signature);
      }
      patches.push(...planned);
    } catch (error: unknown) {
      skipped.push({ id: anomaly.id, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  for (const id of requested ?? []) {
    if (!candidates.some((anomaly) => anomaly.id === id)) {
      skipped.push({ id, reason: "Finding not found in report." });
    }
  }
  const patchSet: XrayPatchSet = { schemaVersion: "1.0.0", targetPath: scan.targetPath, targetHash: scan.targetHash, patches };
  const patchSetPath = patches.length > 0
    ? await writeJson(reportPath.replace(/\.scan\.json$/, "") + ".patchset.json", patchSet)
    : undefined;
  return {
    plannedCount: patches.length,
    planned: patches.map((patch) => ({ id: patch.id, op: patch.op, slide: patch.unitIndex, target: patch.targetId, arguments: patch.arguments })),
    skipped,
    ...(patchSetPath ? { patchSetPath, next: "slidex_apply_patch {baseReportPath, patchSetPath}" } : { next: "Nothing automatable. Author inline patches or report as unresolved." })
  };
}

async function applyPatchTool(argumentsValue: Record<string, unknown>): Promise<unknown> {
  const baseReportPath = String(argumentsValue.baseReportPath ?? "");
  if (!baseReportPath) {
    throw new Error("baseReportPath is required.");
  }
  const baseScan = await readJson<ScanResult>(baseReportPath);
  let patchSet: XrayPatchSet;
  if (Array.isArray(argumentsValue.patches)) {
    patchSet = {
      schemaVersion: "1.0.0",
      targetPath: baseScan.targetPath,
      targetHash: baseScan.targetHash,
      patches: buildPatches(baseScan, argumentsValue.patches as InlinePatch[])
    };
  } else if (argumentsValue.patchSetPath) {
    patchSet = await readJson<XrayPatchSet>(String(argumentsValue.patchSetPath));
  } else {
    throw new Error("patchSetPath or patches is required.");
  }
  const snapshotPath = argumentsValue.snapshotPath
    ? path.resolve(String(argumentsValue.snapshotPath))
    : defaultSlideSnapshotPath(patchSet.targetPath, patchSet.targetHash);
  const result = await applySlidePatchSet(baseScan, patchSet, { includeHidden: true, snapshotPath });
  const applyResultPath = await writeJson(`${snapshotPath}.result.json`, result);
  const verificationReportPath = result.verificationScan
    ? await writeJson(defaultReportPath(result.verificationScan), result.verificationScan)
    : undefined;
  return compactLifecycle(result as unknown as Record<string, unknown>, {
    applyResultPath,
    ...(verificationReportPath ? { verificationReportPath } : {})
  });
}

async function callTool(name: string, argumentsValue: Record<string, unknown>): Promise<unknown> {
  if (name === "slidex_scan") {
    const filePath = String(argumentsValue.filePath ?? "");
    if (!filePath) {
      throw new Error("filePath is required.");
    }
    const { scan, reportPath } = await scanAndSave(
      filePath,
      argumentsValue.includeHidden !== false,
      argumentsValue.profile === undefined ? undefined : String(argumentsValue.profile),
      argumentsValue.reportPath ? String(argumentsValue.reportPath) : undefined,
      argumentsValue.configPath ? String(argumentsValue.configPath) : undefined
    );
    return compactScan(scan, {
      detail: parseDetail(argumentsValue.detail),
      maxAnomalies: clampNumber(argumentsValue.maxAnomalies, DEFAULT_MAX_ANOMALIES, 1, 500),
      reportPath
    });
  }

  if (name === "slidex_scan_visual") {
    const imagePaths = Array.isArray(argumentsValue.imagePaths) ? argumentsValue.imagePaths.map(String) : [];
    const result = await analyzeRenderedSlides(imagePaths);
    const requestedReportPath = argumentsValue.reportPath ? path.resolve(String(argumentsValue.reportPath)) : undefined;
    if (requestedReportPath) {
      await writeJson(requestedReportPath, result);
    }
    return requestedReportPath ? { ...result, reportPath: requestedReportPath } : result;
  }

  if (name === "slidex_get_shapes") {
    const reportPath = String(argumentsValue.reportPath ?? "");
    if (!reportPath || typeof argumentsValue.slide !== "number") {
      throw new Error("reportPath and slide are required.");
    }
    return selectShapes(await readJson<ScanResult>(reportPath), argumentsValue.slide, {
      targetIds: Array.isArray(argumentsValue.targetIds) ? argumentsValue.targetIds.map(String) : undefined,
      limit: clampNumber(argumentsValue.limit, 40, 1, 500)
    });
  }

  if (name === "slidex_plan_patch") {
    return planPatchTool(argumentsValue);
  }

  if (name === "slidex_scan_workspace") {
    const workspaceRoot = path.resolve(String(argumentsValue.workspaceRoot ?? process.env.SLIDEX_WORKSPACE_ROOT ?? process.cwd()));
    const profile = argumentsValue.profile === undefined ? undefined : String(argumentsValue.profile);
    const configPath = argumentsValue.configPath ? String(argumentsValue.configPath) : undefined;
    const maxFiles = typeof argumentsValue.maxFiles === "number" ? Math.max(1, Math.min(100, argumentsValue.maxFiles)) : 20;
    const files = await listPptxFiles(workspaceRoot);
    const results: unknown[] = [];
    for (const file of files.slice(0, maxFiles)) {
      const { scan, reportPath } = await scanAndSave(file, true, profile, undefined, configPath);
      results.push({
        file: scan.targetPath,
        profile: scanQualityProfile(scan),
        ...scan.summary,
        reportPath
      });
    }
    return {
      workspaceRoot,
      discoveredCount: files.length,
      scannedCount: results.length,
      truncated: files.length > results.length,
      results
    };
  }

  if (name === "slidex_diff_scans") {
    const baseReportPath = String(argumentsValue.baseReportPath ?? "");
    const targetReportPath = String(argumentsValue.targetReportPath ?? "");
    if (!baseReportPath || !targetReportPath) {
      throw new Error("baseReportPath and targetReportPath are required.");
    }
    const baseScan = await readJson<ScanResult>(baseReportPath);
    const targetScan = await readJson<ScanResult>(targetReportPath);
    assertCompatibleScans(baseScan, targetScan);
    return compactDiff(diffScanResults(baseScan, targetScan));
  }

  if (name === "slidex_apply_patch") {
    return applyPatchTool(argumentsValue);
  }

  if (name === "slidex_rollback") {
    const applyResultPath = String(argumentsValue.applyResultPath ?? "");
    if (!applyResultPath) {
      throw new Error("applyResultPath is required.");
    }
    const result = await rollbackSlidePatch(await readJson<SlidePatchApplyResult>(applyResultPath), { includeHidden: true });
    return compactLifecycle(result as unknown as Record<string, unknown>, {});
  }

  if (name === "slidex_heal") {
    const maxAttempts = typeof argumentsValue.maxAttempts === "number" ? argumentsValue.maxAttempts : 1;
    if (!Number.isInteger(maxAttempts) || maxAttempts !== 1) {
      throw new Error("slidex_heal supports exactly one patch attempt in this release.");
    }
    return applyPatchTool(argumentsValue);
  }

  throw new Error(`Unknown tool: ${name}`);
}

process.stdin.setEncoding("utf8");
const input = readline.createInterface({ input: process.stdin, terminal: false });
input.on("line", async (line: string) => {
  if (!line.trim()) {
    return;
  }

  let request: JsonRpcRequest;
  try {
    request = JSON.parse(line) as JsonRpcRequest;
  } catch {
    return;
  }

  if (request.id === undefined || request.id === null) {
    return;
  }

  try {
    if (request.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id: request.id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "slidex-ray", version: "0.9.0" },
          instructions: INSTRUCTIONS
        }
      });
      return;
    }

    if (request.method === "tools/list") {
      send({ jsonrpc: "2.0", id: request.id, result: { tools: toolDefinitions() } });
      return;
    }

    if (request.method === "tools/call") {
      const params = request.params ?? {};
      const result = await callTool(
        String(params.name ?? ""),
        (params.arguments ?? {}) as Record<string, unknown>
      );
      send({
        jsonrpc: "2.0",
        id: request.id,
        result: { content: [{ type: "text", text: compactJson(result) }] }
      });
      return;
    }

    send({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: `Method not found: ${request.method}` } });
  } catch (error: unknown) {
    send({
      jsonrpc: "2.0",
      id: request.id,
      result: {
        isError: true,
        content: [{
          type: "text",
          text: JSON.stringify({
            code: "SLIDEX_TOOL_ERROR",
            message: error instanceof Error ? error.message : String(error)
          })
        }]
      }
    });
  }
});
