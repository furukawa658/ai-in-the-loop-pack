import path from "node:path";
import * as vscode from "vscode";
import type { ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { isDockerfileName, scanDockerfile, scanDockerWorkspace } from "./scanner.js";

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

function workspaceRoots(): string[] {
  return (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
}

function updateDiagnostics(result: ScanResult): void {
  const uri = vscode.Uri.file(result.targetPath);
  collection.set(uri, result.anomalies.map((anomaly) => {
    const diagnostic = new vscode.Diagnostic(range(anomaly), `[${anomaly.code}] ${anomaly.message}`, severity(anomaly.severity));
    diagnostic.source = "DOCKER-X-RAY";
    diagnostic.code = anomaly.code;
    return diagnostic;
  }));
  reports.set(uri.fsPath, result);
}

function isDockerDocument(document: vscode.TextDocument): boolean {
  return document.uri.scheme === "file" && (document.languageId === "dockerfile" || isDockerfileName(path.basename(document.uri.fsPath)));
}

async function scanUri(uri: vscode.Uri, silent = false): Promise<ScanResult | undefined> {
  try {
    const maxBytes = vscode.workspace.getConfiguration("dockerXray", uri).get<number>("maxBytes", 1024 * 1024);
    const result = await scanDockerfile(uri.fsPath, { maxBytes });
    updateDiagnostics(result);
    if (!silent) void vscode.window.showInformationMessage(`DOCKER-X-RAY: ${result.summary.errorCount} error(s), ${result.summary.warningCount} warning(s), ${result.summary.infoCount} info in ${path.basename(uri.fsPath)}.`);
    return result;
  } catch (error: unknown) {
    if (!silent) void vscode.window.showErrorMessage(`DOCKER-X-RAY could not scan ${uri.fsPath}: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

function activeDockerfile(): vscode.TextDocument | undefined {
  const document = vscode.window.activeTextEditor?.document;
  if (document && isDockerDocument(document)) return document;
  void vscode.window.showWarningMessage("Open a Dockerfile before running DOCKER-X-RAY.");
  return undefined;
}

export function activate(context: vscode.ExtensionContext): void {
  collection = vscode.languages.createDiagnosticCollection("docker-xray");
  context.subscriptions.push(collection);
  context.subscriptions.push(vscode.commands.registerCommand("dockerXray.scanActive", async () => {
    const document = activeDockerfile();
    if (document) await scanUri(document.uri);
  }));
  context.subscriptions.push(vscode.commands.registerCommand("dockerXray.scanWorkspace", async () => {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders?.length) {
      void vscode.window.showWarningMessage("Open a workspace before scanning Dockerfiles.");
      return;
    }
    let files = 0;
    let errors = 0;
    let warnings = 0;
    for (const folder of folders) {
      const configuration = vscode.workspace.getConfiguration("dockerXray", folder.uri);
      try {
        const scan = await scanDockerWorkspace(folder.uri.fsPath, {
          maxFiles: configuration.get<number>("maxFiles", 50),
          maxBytes: configuration.get<number>("maxBytes", 1024 * 1024)
        });
        for (const result of scan.results) {
          updateDiagnostics(result);
          files += 1;
          errors += result.summary.errorCount;
          warnings += result.summary.warningCount;
        }
      } catch (error: unknown) {
        void vscode.window.showErrorMessage(`DOCKER-X-RAY could not scan ${folder.uri.fsPath}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    void vscode.window.showInformationMessage(`DOCKER-X-RAY scanned ${files} Dockerfile(s): ${errors} error(s), ${warnings} warning(s).`);
  }));
  context.subscriptions.push(vscode.commands.registerCommand("dockerXray.copyAiReport", async () => {
    const document = activeDockerfile();
    if (!document) return;
    const result = reports.get(document.uri.fsPath) ?? await scanUri(document.uri, true);
    if (!result) return;
    await vscode.env.clipboard.writeText(`${JSON.stringify(result, null, 2)}\n`);
    void vscode.window.showInformationMessage("DOCKER-X-RAY copied the scan report.");
  }));
  context.subscriptions.push(vscode.commands.registerCommand("dockerXray.copyMcpConfig", async () => {
    const config = {
      servers: {
        "docker-xray": {
          type: "stdio",
          command: process.execPath,
          args: [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
          env: { ELECTRON_RUN_AS_NODE: "1", DOCKERX_WORKSPACE_ROOTS: workspaceRoots().join(path.delimiter) }
        }
      }
    };
    await vscode.env.clipboard.writeText(`${JSON.stringify(config, null, 2)}\n`);
    void vscode.window.showInformationMessage("DOCKER-X-RAY copied the MCP server configuration.");
  }));
  context.subscriptions.push(vscode.workspace.onDidSaveTextDocument((document) => {
    if (!isDockerDocument(document)) return;
    if (vscode.workspace.getConfiguration("dockerXray", document.uri).get<boolean>("autoScanOnSave", true)) void scanUri(document.uri, true);
  }));
  context.subscriptions.push(vscode.workspace.onDidCloseTextDocument((document) => {
    reports.delete(document.uri.fsPath);
  }));
  context.subscriptions.push(vscode.workspace.onDidDeleteFiles((event) => {
    for (const uri of event.files) {
      collection.delete(uri);
      reports.delete(uri.fsPath);
    }
  }));
  const definitionsChanged = new vscode.EventEmitter<void>();
  context.subscriptions.push(definitionsChanged);
  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => definitionsChanged.fire()));
  const provider: vscode.McpServerDefinitionProvider<vscode.McpStdioServerDefinition> = {
    onDidChangeMcpServerDefinitions: definitionsChanged.event,
    provideMcpServerDefinitions: () => [new vscode.McpStdioServerDefinition(
      "DOCKER-X-RAY",
      process.execPath,
      [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
      { ELECTRON_RUN_AS_NODE: "1", DOCKERX_WORKSPACE_ROOTS: workspaceRoots().join(path.delimiter) },
      String(context.extension.packageJSON.version)
    )]
  };
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider("docker-xray.local", provider));
}

export function deactivate(): void {
  reports.clear();
}
