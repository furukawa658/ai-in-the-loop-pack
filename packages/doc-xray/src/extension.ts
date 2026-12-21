import * as vscode from "vscode";
import path from "node:path";
import { renderScanMarkdown, type ScanResult, type XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { scanDocument } from "./scanner.js";

const diagnostics = new Map<string, ScanResult>();
let collection: vscode.DiagnosticCollection;
let nativeWasmPath: string;
const MAX_CACHED_RESULTS = 100;
const MAX_CACHE_SHAPES = 100_000;
const MAX_CACHE_ANOMALIES = 100_000;
const MAX_WORKSPACE_SHAPES = MAX_CACHE_SHAPES;
const MAX_WORKSPACE_ANOMALIES = MAX_CACHE_ANOMALIES;
let cachedShapes = 0;
let cachedAnomalies = 0;

function severity(value: XrayAnomaly["severity"]): vscode.DiagnosticSeverity {
  return value === "error" ? vscode.DiagnosticSeverity.Error : value === "warning" ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Information;
}

function supported(uri: vscode.Uri): boolean {
  return [".md", ".docx"].includes(path.extname(uri.fsPath).toLowerCase());
}

function resultSizes(result: ScanResult): { shapes: number; anomalies: number } {
  return {
    shapes: result.units.reduce((count, unit) => count + unit.shapes.length, 0),
    anomalies: result.anomalies.length
  };
}

function removeCachedResult(filePath: string): void {
  const cached = diagnostics.get(filePath);
  if (!cached) return;
  const sizes = resultSizes(cached);
  cachedShapes -= sizes.shapes;
  cachedAnomalies -= sizes.anomalies;
  collection.delete(vscode.Uri.file(filePath));
  diagnostics.delete(filePath);
}

function updateDiagnostics(uri: vscode.Uri, result: ScanResult): void {
  collection.set(uri, result.anomalies.map((anomaly) => {
    const startLine = Math.max(0, (anomaly.location?.line ?? 1) - 1);
    const endLine = Math.max(startLine, (anomaly.location?.endLine ?? anomaly.location?.line ?? 1) - 1);
    const diagnostic = new vscode.Diagnostic(new vscode.Range(startLine, 0, endLine, 1), `[${anomaly.code}] ${anomaly.message}`, severity(anomaly.severity));
    diagnostic.source = "DOC-X-RAY";
    diagnostic.code = anomaly.code;
    return diagnostic;
  }));
  removeCachedResult(uri.fsPath);
  const sizes = resultSizes(result);
  while (
    diagnostics.size > 0
    && (diagnostics.size >= MAX_CACHED_RESULTS || cachedShapes + sizes.shapes > MAX_CACHE_SHAPES || cachedAnomalies + sizes.anomalies > MAX_CACHE_ANOMALIES)
  ) {
    const oldestPath = diagnostics.keys().next().value;
    if (oldestPath === undefined) break;
    removeCachedResult(oldestPath);
  }
  diagnostics.set(uri.fsPath, result);
  cachedShapes += sizes.shapes;
  cachedAnomalies += sizes.anomalies;
}

async function selectDocument(): Promise<vscode.Uri | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
  if (active && supported(active)) return active;
  return (await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    filters: { Document: ["md", "docx"] },
    title: "Select a Markdown or DOCX file for DOC-X-RAY"
  }))?.[0];
}

async function scanUri(uri: vscode.Uri, silent = false): Promise<ScanResult | undefined> {
  try {
    const maxBytes = vscode.workspace.getConfiguration("docXray", uri).get<number>("maxBytes", 5_242_880);
    const result = await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification,
      title: `DOC-X-RAY: ${path.basename(uri.fsPath)}`,
      cancellable: false
    }, () => scanDocument(uri.fsPath, { maxBytes, nativeWasmPath }));
    updateDiagnostics(uri, result);
    if (!silent) void vscode.window.showInformationMessage(`DOC-X-RAY scan complete: ${result.summary.errorCount} error(s), ${result.summary.warningCount} warning(s)`);
    return result;
  } catch (error: unknown) {
    void vscode.window.showErrorMessage(`DOC-X-RAY could not scan ${uri.fsPath}: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

async function latest(): Promise<ScanResult | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
  if (active) {
    const cached = diagnostics.get(active.fsPath);
    if (cached) return cached;
  }
  const selected = await selectDocument();
  return selected ? scanUri(selected) : undefined;
}

async function scanWorkspace(): Promise<void> {
  if (!vscode.workspace.workspaceFolders?.length) {
    void vscode.window.showWarningMessage("Open a workspace before scanning documents.");
    return;
  }
  const files = await vscode.workspace.findFiles("**/*.{md,docx}", "**/{node_modules,dist,.git}/**", 101);
  let scannedCount = 0;
  let shapeCount = 0;
  let anomalyCount = 0;
  let truncated = files.length > 100;
  for (const file of files.slice(0, 100)) {
    const result = await scanUri(file, true);
    if (!result) continue;
    const resultShapes = result.units.reduce((count, unit) => count + unit.shapes.length, 0);
    if (shapeCount + resultShapes > MAX_WORKSPACE_SHAPES || anomalyCount + result.anomalies.length > MAX_WORKSPACE_ANOMALIES) {
      removeCachedResult(file.fsPath);
      truncated = true;
      break;
    }
    shapeCount += resultShapes;
    anomalyCount += result.anomalies.length;
    scannedCount += 1;
  }
  void vscode.window.showInformationMessage(`DOC-X-RAY scanned ${scannedCount} document file(s).${truncated ? " The workspace scan was limited for safety." : ""}`);
}

export function activate(context: vscode.ExtensionContext): void {
  nativeWasmPath = context.asAbsolutePath(path.join("dist", "native", "doc-xray-native.wasm"));
  process.env.DOCXRAY_WASM_PATH = nativeWasmPath;
  collection = vscode.languages.createDiagnosticCollection("doc-xray");
  context.subscriptions.push(collection);
  context.subscriptions.push(vscode.commands.registerCommand("docXray.scanActive", async () => {
    const selected = await selectDocument();
    if (selected) await scanUri(selected);
  }));
  context.subscriptions.push(vscode.commands.registerCommand("docXray.scanWorkspace", scanWorkspace));
  context.subscriptions.push(vscode.commands.registerCommand("docXray.copyAiReport", async () => {
    const result = await latest();
    if (result) {
      await vscode.env.clipboard.writeText(JSON.stringify(result, null, 2));
      void vscode.window.showInformationMessage("DOC-X-RAY copied the AI report.");
    }
  }));
  context.subscriptions.push(vscode.commands.registerCommand("docXray.saveAiReport", async () => {
    const result = await latest();
    if (!result) return;
    const target = await vscode.window.showSaveDialog({ filters: { JSON: ["json"], Markdown: ["md"] }, saveLabel: "Save DOC-X-RAY Report" });
    if (!target) return;
    const content = target.fsPath.toLowerCase().endsWith(".md") ? renderScanMarkdown(result) : JSON.stringify(result, null, 2);
    await vscode.workspace.fs.writeFile(target, Buffer.from(content, "utf8"));
    void vscode.window.showTextDocument(target);
  }));

  const provider: vscode.McpServerDefinitionProvider<vscode.McpStdioServerDefinition> = {
    provideMcpServerDefinitions: () => [new vscode.McpStdioServerDefinition(
      "DOC-X-RAY",
      process.execPath,
      [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
      { ELECTRON_RUN_AS_NODE: "1", DOCX_WORKSPACE_ROOT: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "", DOCXRAY_WASM_PATH: nativeWasmPath },
      String(context.extension.packageJSON.version)
    )]
  };
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider("doc-xray.local", provider));
  const watcher = vscode.workspace.createFileSystemWatcher("**/*.{md,docx}");
  context.subscriptions.push(watcher);
  context.subscriptions.push(watcher.onDidChange((uri) => {
    if (vscode.workspace.getConfiguration("docXray", uri).get<boolean>("autoScanOnSave", true)) void scanUri(uri, true);
  }));
}

export function deactivate(): void {
  diagnostics.clear();
  cachedShapes = 0;
  cachedAnomalies = 0;
}
