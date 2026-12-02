import * as vscode from "vscode";
import path from "node:path";
import { renderScanMarkdown, type ScanResult, type XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { scanWorkflow } from "./scanner.js";

const diagnostics = new Map<string, ScanResult>();
let collection: vscode.DiagnosticCollection;

function severity(value: XrayAnomaly["severity"]): vscode.DiagnosticSeverity {
  return value === "error"
    ? vscode.DiagnosticSeverity.Error
    : value === "warning"
      ? vscode.DiagnosticSeverity.Warning
      : vscode.DiagnosticSeverity.Information;
}

function workspaceRoot(uri?: vscode.Uri): string {
  const activeUri = uri ?? vscode.window.activeTextEditor?.document.uri;
  const folder = activeUri ? vscode.workspace.getWorkspaceFolder(activeUri) : undefined;
  return folder?.uri.fsPath
    ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
    ?? process.cwd();
}

function updateDiagnostics(uri: vscode.Uri, result: ScanResult): void {
  collection.set(uri, result.anomalies.map((anomaly) => {
    const diagnostic = new vscode.Diagnostic(
      new vscode.Range(0, 0, 0, 1),
      `[${anomaly.code}] ${anomaly.message}`,
      severity(anomaly.severity)
    );
    diagnostic.source = "PIPE-X-RAY";
    diagnostic.code = anomaly.code;
    return diagnostic;
  }));
  diagnostics.set(uri.fsPath, result);
}

async function selectWorkflow(): Promise<vscode.Uri | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
  if (active && [".yml", ".yaml"].includes(path.extname(active.fsPath).toLowerCase())) {
    return active;
  }
  return (await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    filters: { Workflow: ["yml", "yaml"] },
    title: "Select a GitHub Actions workflow for PIPE-X-RAY"
  }))?.[0];
}

async function scanUri(uri: vscode.Uri, silent = false): Promise<ScanResult | undefined> {
  try {
    const maxBytes = vscode.workspace.getConfiguration("pipeXray", uri).get<number>("maxBytes", 2 * 1024 * 1024);
    const result = await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification,
      title: `PIPE-X-RAY: ${path.basename(uri.fsPath)}`,
      cancellable: false
    }, () => scanWorkflow(uri.fsPath, { workspaceRoot: workspaceRoot(uri), maxBytes }));
    updateDiagnostics(uri, result);
    if (!silent) {
      void vscode.window.showInformationMessage(`PIPE-X-RAY scan complete: ${result.summary.errorCount} error(s), ${result.summary.warningCount} warning(s)`);
    }
    return result;
  } catch (error: unknown) {
    void vscode.window.showErrorMessage(`PIPE-X-RAY could not scan ${uri.fsPath}: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

async function latestResult(): Promise<ScanResult | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
  if (active) {
    const cached = diagnostics.get(active.fsPath);
    if (cached) return cached;
  }
  const selected = await selectWorkflow();
  return selected ? scanUri(selected) : undefined;
}

async function scanWorkspace(): Promise<void> {
  const root = vscode.workspace.workspaceFolders?.[0];
  if (!root) {
    void vscode.window.showWarningMessage("Open a workspace before scanning GitHub Actions workflows.");
    return;
  }
  const files = await vscode.workspace.findFiles(".github/workflows/*.{yml,yaml}", "**/{node_modules,dist,.git}/**", 100);
  for (const file of files) await scanUri(file, true);
  void vscode.window.showInformationMessage(`PIPE-X-RAY scanned ${files.length} workflow file(s).`);
}

export function activate(context: vscode.ExtensionContext): void {
  collection = vscode.languages.createDiagnosticCollection("pipe-xray");
  context.subscriptions.push(collection);
  context.subscriptions.push(vscode.commands.registerCommand("pipeXray.scanActive", async () => {
    const selected = await selectWorkflow();
    if (selected) await scanUri(selected);
  }));
  context.subscriptions.push(vscode.commands.registerCommand("pipeXray.scanWorkspace", scanWorkspace));
  context.subscriptions.push(vscode.commands.registerCommand("pipeXray.copyAiReport", async () => {
    const result = await latestResult();
    if (result) {
      await vscode.env.clipboard.writeText(JSON.stringify(result, null, 2));
      void vscode.window.showInformationMessage("PIPE-X-RAY copied the AI report.");
    }
  }));
  context.subscriptions.push(vscode.commands.registerCommand("pipeXray.saveAiReport", async () => {
    const result = await latestResult();
    if (!result) return;
    const target = await vscode.window.showSaveDialog({
      filters: { JSON: ["json"], Markdown: ["md"] },
      saveLabel: "Save PIPE-X-RAY Report"
    });
    if (!target) return;
    const content = target.fsPath.toLowerCase().endsWith(".md")
      ? renderScanMarkdown(result)
      : JSON.stringify(result, null, 2);
    await vscode.workspace.fs.writeFile(target, Buffer.from(content, "utf8"));
    void vscode.window.showTextDocument(target);
  }));

  const provider: vscode.McpServerDefinitionProvider<vscode.McpStdioServerDefinition> = {
    provideMcpServerDefinitions: () => [new vscode.McpStdioServerDefinition(
      "PIPE-X-RAY",
      process.execPath,
      [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
      {
        ELECTRON_RUN_AS_NODE: "1",
        PIPEX_WORKSPACE_ROOT: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? ""
      },
      String(context.extension.packageJSON.version)
    )]
  };
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider("pipe-xray.local", provider));

  const watcher = vscode.workspace.createFileSystemWatcher("**/.github/workflows/*.{yml,yaml}");
  context.subscriptions.push(watcher);
  context.subscriptions.push(watcher.onDidChange((uri) => {
    if (vscode.workspace.getConfiguration("pipeXray", uri).get<boolean>("autoScanOnSave", true)) {
      void scanUri(uri, true);
    }
  }));
}

export function deactivate(): void {
  diagnostics.clear();
}
