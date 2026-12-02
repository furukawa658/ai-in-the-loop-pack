import * as vscode from "vscode";
import path from "node:path";
import { renderScanMarkdown, type ScanResult, type XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { scanPptx } from "./scanner.js";

const diagnostics = new Map<string, ScanResult>();
let diagnosticCollection: vscode.DiagnosticCollection;

function anomalySeverity(severity: XrayAnomaly["severity"]): vscode.DiagnosticSeverity {
  if (severity === "error") {
    return vscode.DiagnosticSeverity.Error;
  }
  if (severity === "warning") {
    return vscode.DiagnosticSeverity.Warning;
  }
  return vscode.DiagnosticSeverity.Information;
}

function updateDiagnostics(uri: vscode.Uri, result: ScanResult): void {
  const items = result.anomalies.map((anomaly) => {
    const diagnostic = new vscode.Diagnostic(
      new vscode.Range(0, 0, 0, 1),
      `[${anomaly.code}] ${anomaly.message}`,
      anomalySeverity(anomaly.severity)
    );
    diagnostic.source = "SLIDEX-RAY";
    diagnostic.code = anomaly.code;
    return diagnostic;
  });
  diagnosticCollection.set(uri, items);
  diagnostics.set(uri.fsPath, result);
}

function safeMargin(): { left: number; right: number; top: number; bottom: number } {
  const configured = vscode.workspace.getConfiguration("slidexRay").get<{ left: number; right: number; top: number; bottom: number }>("safeMargin");
  return configured ?? { left: 0.05, right: 0.05, top: 0.06, bottom: 0.07 };
}

async function selectActivePptx(): Promise<vscode.Uri | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
  if (active?.fsPath.toLowerCase().endsWith(".pptx")) {
    return active;
  }
  const selected = await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    filters: { PowerPoint: ["pptx"] },
    title: "Select a PPTX file for SLIDEX-RAY"
  });
  return selected?.[0];
}

async function scanUri(uri: vscode.Uri, silent = false): Promise<ScanResult | undefined> {
  try {
    const result = await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification,
      title: `SLIDEX-RAY: ${path.basename(uri.fsPath)}`,
      cancellable: false
    }, () => scanPptx(uri.fsPath, { safeMargin: safeMargin(), includeHidden: true }));
    updateDiagnostics(uri, result);
    if (!silent) {
      const label = `${result.summary.errorCount} error(s), ${result.summary.warningCount} warning(s)`;
      void vscode.window.showInformationMessage(`SLIDEX-RAY scan complete: ${label}`);
    }
    return result;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    void vscode.window.showErrorMessage(`SLIDEX-RAY could not scan ${uri.fsPath}: ${message}`);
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
  const selected = await selectActivePptx();
  return selected ? scanUri(selected) : undefined;
}

async function scanWorkspace(): Promise<void> {
  if (!vscode.workspace.workspaceFolders?.length) {
    void vscode.window.showWarningMessage("Open a workspace before scanning PPTX files.");
    return;
  }
  const files = await vscode.workspace.findFiles("**/*.pptx", "**/{node_modules,dist,.git}/**", 100);
  if (files.length === 0) {
    void vscode.window.showInformationMessage("SLIDEX-RAY found no PPTX files in the workspace.");
    return;
  }
  for (const file of files) {
    await scanUri(file, true);
  }
  void vscode.window.showInformationMessage(`SLIDEX-RAY scanned ${files.length} PPTX file(s).`);
}

export function activate(context: vscode.ExtensionContext): void {
  diagnosticCollection = vscode.languages.createDiagnosticCollection("slidex-ray");
  context.subscriptions.push(diagnosticCollection);

  context.subscriptions.push(vscode.commands.registerCommand("slidexRay.scanActive", async () => {
    const selected = await selectActivePptx();
    if (selected) {
      await scanUri(selected);
    }
  }));
  context.subscriptions.push(vscode.commands.registerCommand("slidexRay.scanWorkspace", scanWorkspace));
  context.subscriptions.push(vscode.commands.registerCommand("slidexRay.copyAiReport", async () => {
    const result = await latestResult();
    if (result) {
      await vscode.env.clipboard.writeText(JSON.stringify(result, null, 2));
      void vscode.window.showInformationMessage("SLIDEX-RAY copied the AI report.");
    }
  }));
  context.subscriptions.push(vscode.commands.registerCommand("slidexRay.saveAiReport", async () => {
    const result = await latestResult();
    if (!result) {
      return;
    }
    const target = await vscode.window.showSaveDialog({
      filters: { JSON: ["json"], Markdown: ["md"] },
      saveLabel: "Save SLIDEX-RAY Report"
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
        "SLIDEX-RAY",
        process.execPath,
        [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
        {
          ELECTRON_RUN_AS_NODE: "1",
          SLIDEX_WORKSPACE_ROOT: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? ""
        },
        String(context.extension.packageJSON.version)
      )
    ]
  };
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider("slidex-ray.local", provider));

  const watcher = vscode.workspace.createFileSystemWatcher("**/*.pptx");
  context.subscriptions.push(watcher);
  context.subscriptions.push(watcher.onDidChange((uri) => {
    const autoScan = vscode.workspace.getConfiguration("slidexRay", uri).get<boolean>("autoScanOnSave", true);
    if (autoScan) {
      void scanUri(uri, true);
    }
  }));
}

export function deactivate(): void {
  diagnostics.clear();
}
