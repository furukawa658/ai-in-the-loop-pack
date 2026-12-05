import * as vscode from "vscode";
import path from "node:path";
import { renderScanMarkdown, type ScanResult, type XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { scanSheet, type SheetScanOptions } from "./scanner.js";

const diagnostics = new Map<string, ScanResult>();
let diagnosticCollection: vscode.DiagnosticCollection;
let nativeWasmPath: string;

function anomalySeverity(severity: XrayAnomaly["severity"]): vscode.DiagnosticSeverity {
  if (severity === "error") {
    return vscode.DiagnosticSeverity.Error;
  }
  if (severity === "warning") {
    return vscode.DiagnosticSeverity.Warning;
  }
  return vscode.DiagnosticSeverity.Information;
}

function scanOptions(uri: vscode.Uri): SheetScanOptions {
  const configuration = vscode.workspace.getConfiguration("sheetXray", uri);
  const delimiter = configuration.get<string>("csvDelimiter", "");
  return {
    includeHidden: configuration.get<boolean>("includeHidden", true),
    csvDelimiter: delimiter || undefined,
    nativeWasmPath
  };
}

function updateDiagnostics(uri: vscode.Uri, result: ScanResult): void {
  const items = result.anomalies.map((anomaly) => {
    const diagnostic = new vscode.Diagnostic(
      new vscode.Range(0, 0, 0, 1),
      `[${anomaly.code}] ${anomaly.message}`,
      anomalySeverity(anomaly.severity)
    );
    diagnostic.source = "SHEET-X-RAY";
    diagnostic.code = anomaly.code;
    return diagnostic;
  });
  diagnosticCollection.set(uri, items);
  diagnostics.set(uri.fsPath, result);
}

async function selectActiveSpreadsheet(): Promise<vscode.Uri | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
  if (active && [".xlsx", ".csv"].includes(path.extname(active.fsPath).toLowerCase())) {
    return active;
  }
  const selected = await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    filters: { Spreadsheet: ["xlsx", "csv"] },
    title: "Select an XLSX or CSV file for SHEET-X-RAY"
  });
  return selected?.[0];
}

async function scanUri(uri: vscode.Uri, silent = false): Promise<ScanResult | undefined> {
  try {
    const result = await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification,
      title: `SHEET-X-RAY: ${path.basename(uri.fsPath)}`,
      cancellable: false
    }, () => scanSheet(uri.fsPath, scanOptions(uri)));
    updateDiagnostics(uri, result);
    if (!silent) {
      const label = `${result.summary.errorCount} error(s), ${result.summary.warningCount} warning(s)`;
      void vscode.window.showInformationMessage(`SHEET-X-RAY scan complete: ${label}`);
    }
    return result;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    void vscode.window.showErrorMessage(`SHEET-X-RAY could not scan ${uri.fsPath}: ${message}`);
    return undefined;
  }
}

async function latestResult(): Promise<ScanResult | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
  if (active) {
    const cached = diagnostics.get(active.fsPath);
    if (cached) {
      return cached;
    }
  }
  const selected = await selectActiveSpreadsheet();
  return selected ? scanUri(selected) : undefined;
}

async function scanWorkspace(): Promise<void> {
  if (!vscode.workspace.workspaceFolders?.length) {
    void vscode.window.showWarningMessage("Open a workspace before scanning spreadsheets.");
    return;
  }
  const files = await vscode.workspace.findFiles("**/*.{xlsx,csv}", "**/{node_modules,dist,.git}/**", 100);
  if (files.length === 0) {
    void vscode.window.showInformationMessage("SHEET-X-RAY found no XLSX or CSV files in the workspace.");
    return;
  }
  for (const file of files) {
    await scanUri(file, true);
  }
  void vscode.window.showInformationMessage(`SHEET-X-RAY scanned ${files.length} spreadsheet file(s).`);
}

export function activate(context: vscode.ExtensionContext): void {
  nativeWasmPath = context.asAbsolutePath(path.join("dist", "native", "sheet-xray-native.wasm"));
  diagnosticCollection = vscode.languages.createDiagnosticCollection("sheet-xray");
  context.subscriptions.push(diagnosticCollection);
  context.subscriptions.push(vscode.commands.registerCommand("sheetXray.scanActive", async () => {
    const selected = await selectActiveSpreadsheet();
    if (selected) {
      await scanUri(selected);
    }
  }));
  context.subscriptions.push(vscode.commands.registerCommand("sheetXray.scanWorkspace", scanWorkspace));
  context.subscriptions.push(vscode.commands.registerCommand("sheetXray.copyAiReport", async () => {
    const result = await latestResult();
    if (result) {
      await vscode.env.clipboard.writeText(JSON.stringify(result, null, 2));
      void vscode.window.showInformationMessage("SHEET-X-RAY copied the AI report.");
    }
  }));
  context.subscriptions.push(vscode.commands.registerCommand("sheetXray.saveAiReport", async () => {
    const result = await latestResult();
    if (!result) {
      return;
    }
    const target = await vscode.window.showSaveDialog({
      filters: { JSON: ["json"], Markdown: ["md"] },
      saveLabel: "Save SHEET-X-RAY Report"
    });
    if (!target) {
      return;
    }
    const content = target.fsPath.toLowerCase().endsWith(".md")
      ? renderScanMarkdown(result)
      : JSON.stringify(result, null, 2);
    await vscode.workspace.fs.writeFile(target, Buffer.from(content, "utf8"));
    void vscode.window.showTextDocument(target);
  }));

  const provider: vscode.McpServerDefinitionProvider<vscode.McpStdioServerDefinition> = {
    provideMcpServerDefinitions: () => [
      new vscode.McpStdioServerDefinition(
        "SHEET-X-RAY",
        process.execPath,
        [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
        {
          ELECTRON_RUN_AS_NODE: "1",
          SHEETX_WORKSPACE_ROOT: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "",
          SHEETXRAY_WASM_PATH: nativeWasmPath
        },
        String(context.extension.packageJSON.version)
      )
    ]
  };
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider("sheet-xray.local", provider));

  const watcher = vscode.workspace.createFileSystemWatcher("**/*.{xlsx,csv}");
  context.subscriptions.push(watcher);
  context.subscriptions.push(watcher.onDidChange((uri) => {
    const autoScan = vscode.workspace.getConfiguration("sheetXray", uri).get<boolean>("autoScanOnSave", true);
    if (autoScan) {
      void scanUri(uri, true);
    }
  }));
}

export function deactivate(): void {
  diagnostics.clear();
}
