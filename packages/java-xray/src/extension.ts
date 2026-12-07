import path from "node:path";
import * as vscode from "vscode";
import type { ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { repairJava } from "./repair.js";
import { scanJava } from "./scanner.js";

let collection: vscode.DiagnosticCollection;
const reports = new Map<string, ScanResult>();

function severity(value: XrayAnomaly["severity"]): vscode.DiagnosticSeverity {
  return value === "error"
    ? vscode.DiagnosticSeverity.Error
    : value === "warning"
      ? vscode.DiagnosticSeverity.Warning
      : vscode.DiagnosticSeverity.Information;
}

function range(anomaly: XrayAnomaly): vscode.Range {
  const line = Math.max(0, (anomaly.location?.line ?? 1) - 1);
  const column = Math.max(0, (anomaly.location?.column ?? 1) - 1);
  return new vscode.Range(line, column, anomaly.location?.endLine ? anomaly.location.endLine - 1 : line, anomaly.location?.endColumn ? anomaly.location.endColumn - 1 : column + 1);
}

function updateDiagnostics(result: ScanResult): void {
  const files = new Set(result.units.map((unit) => unit.sourcePath));
  for (const filePath of files) collection.delete(vscode.Uri.file(filePath));
  for (const filePath of files) {
    const diagnostics = result.anomalies.filter((anomaly) => anomaly.evidence.file === filePath).map((anomaly) => {
      const diagnostic = new vscode.Diagnostic(range(anomaly), `[${anomaly.code}] ${anomaly.message}`, severity(anomaly.severity));
      diagnostic.source = "JAVA-X-RAY";
      diagnostic.code = anomaly.code;
      return diagnostic;
    });
    collection.set(vscode.Uri.file(filePath), diagnostics);
  }
  for (const unit of result.units) reports.set(unit.sourcePath, result);
}

function optionsFor(uri: vscode.Uri): { maxBytes: number; maxFiles: number } {
  const configuration = vscode.workspace.getConfiguration("javaXray", uri);
  return {
    maxBytes: configuration.get<number>("maxBytes", 2 * 1024 * 1024),
    maxFiles: configuration.get<number>("maxFiles", 200)
  };
}

async function scanUri(uri: vscode.Uri, silent = false): Promise<ScanResult | undefined> {
  try {
    const result = await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification,
      title: `JAVA-X-RAY: ${path.basename(uri.fsPath)}`,
      cancellable: false
    }, () => scanJava(uri.fsPath, optionsFor(uri)));
    updateDiagnostics(result);
    if (!silent) void vscode.window.showInformationMessage(`JAVA-X-RAY scanned ${result.summary.targetCount} Java file(s): ${result.summary.errorCount} error(s), ${result.summary.warningCount} warning(s).`);
    return result;
  } catch (error: unknown) {
    void vscode.window.showErrorMessage(`JAVA-X-RAY could not scan ${uri.fsPath}: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

async function activeJavaDocument(): Promise<vscode.TextDocument | undefined> {
  const document = vscode.window.activeTextEditor?.document;
  if (document?.languageId === "java") return document;
  void vscode.window.showWarningMessage("Open a Java file before running JAVA-X-RAY repair.");
  return undefined;
}

function quickFixes(document: vscode.TextDocument, context: vscode.CodeActionContext): vscode.CodeAction[] {
  const report = reports.get(document.uri.fsPath);
  if (!report) return [];
  if (!context.diagnostics.some((diagnostic) => diagnostic.source === "JAVA-X-RAY" && ["JAVA-002", "JAVA-005", "JAVA-006"].includes(String(diagnostic.code)))) return [];
  const action = new vscode.CodeAction("Apply JAVA-X-RAY bounded repairs", vscode.CodeActionKind.QuickFix);
  action.command = { command: "javaXray.repairActive", title: "Apply JAVA-X-RAY bounded repairs" };
  action.diagnostics = [...context.diagnostics];
  return [action];
}

export function activate(context: vscode.ExtensionContext): void {
  collection = vscode.languages.createDiagnosticCollection("java-xray");
  context.subscriptions.push(collection);
  context.subscriptions.push(vscode.commands.registerCommand("javaXray.scanActive", async () => {
    const document = await activeJavaDocument();
    if (document) await scanUri(document.uri);
  }));
  context.subscriptions.push(vscode.commands.registerCommand("javaXray.scanWorkspace", async () => {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders?.length) {
      void vscode.window.showWarningMessage("Open a workspace before scanning Java sources.");
      return;
    }
    for (const folder of folders) await scanUri(folder.uri);
  }));
  context.subscriptions.push(vscode.commands.registerCommand("javaXray.repairActive", async () => {
    const document = await activeJavaDocument();
    if (!document) return;
    await document.save();
    try {
      const result = await repairJava(document.uri.fsPath);
      await scanUri(document.uri, true);
      if (result.rolledBack) {
        void vscode.window.showWarningMessage("JAVA-X-RAY rolled back the bounded repair because error findings increased.");
      } else {
        void vscode.window.showInformationMessage(`JAVA-X-RAY applied ${result.actions.length} bounded repair(s).`);
      }
    } catch (error: unknown) {
      void vscode.window.showErrorMessage(`JAVA-X-RAY could not repair ${document.uri.fsPath}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }));
  context.subscriptions.push(vscode.commands.registerCommand("javaXray.copyMcpConfig", async () => {
    const config = {
      servers: {
        "java-xray": {
          type: "stdio",
          command: process.execPath,
          args: [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
          env: {
            ELECTRON_RUN_AS_NODE: "1",
            JAVAX_WORKSPACE_ROOT: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? ""
          }
        }
      }
    };
    await vscode.env.clipboard.writeText(`${JSON.stringify(config, null, 2)}\n`);
    void vscode.window.showInformationMessage("JAVA-X-RAY copied the MCP server configuration.");
  }));
  const watcher = vscode.workspace.createFileSystemWatcher("**/*.java");
  context.subscriptions.push(watcher);
  context.subscriptions.push(watcher.onDidChange((uri) => {
    if (vscode.workspace.getConfiguration("javaXray", uri).get<boolean>("autoScanOnSave", true)) void scanUri(uri, true);
  }));
  context.subscriptions.push(vscode.languages.registerCodeActionsProvider(
    { language: "java", scheme: "file" },
    { provideCodeActions: (document, _range, codeActionContext) => quickFixes(document, codeActionContext) },
    { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
  ));
  const provider: vscode.McpServerDefinitionProvider<vscode.McpStdioServerDefinition> = {
    provideMcpServerDefinitions: () => [new vscode.McpStdioServerDefinition(
      "JAVA-X-RAY",
      process.execPath,
      [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
      { ELECTRON_RUN_AS_NODE: "1", JAVAX_WORKSPACE_ROOT: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "" },
      String(context.extension.packageJSON.version)
    )]
  };
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider("java-xray.local", provider));
}

export function deactivate(): void {
  reports.clear();
}
