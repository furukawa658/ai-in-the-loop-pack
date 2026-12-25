import * as vscode from "vscode";
import path from "node:path";
import { renderScanMarkdown, type ScanResult, type XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { verifyCsharpChange } from "./change.js";
import { scanCsharpProject } from "./project.js";
import { repairCsharp } from "./repair.js";
import { toSarif } from "./sarif.js";
import { isSupportedCsharpFile, scanCsharp } from "./scanner.js";

const cache = new Map<string, ScanResult>();
let collection: vscode.DiagnosticCollection;

function severity(value: XrayAnomaly["severity"]): vscode.DiagnosticSeverity {
  if (value === "error") return vscode.DiagnosticSeverity.Error;
  if (value === "warning") return vscode.DiagnosticSeverity.Warning;
  return vscode.DiagnosticSeverity.Information;
}

function range(document: vscode.TextDocument, anomaly: XrayAnomaly): vscode.Range {
  const startLine = Math.max(0, Math.min((anomaly.location?.line ?? 1) - 1, document.lineCount - 1));
  const startColumn = Math.max(0, Math.min((anomaly.location?.column ?? 1) - 1, document.lineAt(startLine).text.length));
  const endLine = Math.max(startLine, Math.min((anomaly.location?.endLine ?? startLine + 1) - 1, document.lineCount - 1));
  const rawEndColumn = Math.max(0, Math.min((anomaly.location?.endColumn ?? startColumn + 2) - 1, document.lineAt(endLine).text.length));
  return new vscode.Range(startLine, startColumn, endLine, endLine === startLine ? Math.max(startColumn + 1, rawEndColumn) : rawEndColumn);
}

function supported(uri: vscode.Uri): boolean {
  return isSupportedCsharpFile(uri.fsPath);
}

function update(uri: vscode.Uri, result: ScanResult): void {
  cache.set(uri.fsPath, result);
  const document = vscode.workspace.textDocuments.find((item) => item.uri.toString() === uri.toString());
  collection.set(uri, result.anomalies.map((item) => {
    const diagnostic = new vscode.Diagnostic(document ? range(document, item) : new vscode.Range(0, 0, 0, 1), `[${item.code}] ${item.message}`, severity(item.severity));
    diagnostic.source = "CSHARP-X-RAY";
    diagnostic.code = item.code;
    return diagnostic;
  }));
}

async function scanUri(uri: vscode.Uri, silent = false): Promise<ScanResult | undefined> {
  try {
    const result = await scanCsharp(uri.fsPath, {
      maxBytes: vscode.workspace.getConfiguration("csharpXray", uri).get<number>("maxBytes", 4 * 1024 * 1024)
    });
    update(uri, result);
    if (!silent) void vscode.window.showInformationMessage(`CSHARP-X-RAY: ${result.summary.errorCount} error(s), ${result.summary.warningCount} warning(s)`);
    return result;
  } catch (error: unknown) {
    void vscode.window.showErrorMessage(`CSHARP-X-RAY: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

async function select(): Promise<vscode.Uri | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
  if (active && supported(active)) return active;
  return (await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    filters: { "C# and .NET project files": ["cs", "csproj", "config"] },
    title: "Select a C# file for CSHARP-X-RAY"
  }))?.[0];
}

async function latest(): Promise<ScanResult | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
  if (active && cache.has(active.fsPath)) return cache.get(active.fsPath);
  const selected = await select();
  return selected ? scanUri(selected) : undefined;
}

function updateProjectDiagnostics(result: ScanResult): void {
  for (const [unitIndex, unit] of result.units.entries()) {
    const unitAnomalies = result.anomalies.filter((item) => item.unitIndex === unitIndex);
    const unitResult = { ...result, units: [unit], summary: {
      targetCount: 1,
      errorCount: unitAnomalies.filter((item) => item.severity === "error").length,
      warningCount: unitAnomalies.filter((item) => item.severity === "warning").length,
      infoCount: unitAnomalies.filter((item) => item.severity === "info").length
    }, anomalies: unitAnomalies };
    update(vscode.Uri.file(unit.sourcePath), unitResult);
  }
}

async function scanProject(): Promise<void> {
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!root) {
    void vscode.window.showWarningMessage("CSHARP-X-RAY requires an open workspace to scan a project.");
    return;
  }
  const maxFiles = vscode.workspace.getConfiguration("csharpXray").get<number>("maxFiles", 1000);
  const result = (await scanCsharpProject(root, { maxFiles })).scan;
  updateProjectDiagnostics(result);
  cache.set(path.join(root, "csharp-xray-project.json"), result);
  void vscode.window.showInformationMessage(`CSHARP-X-RAY scanned ${result.summary.targetCount} file(s): ${result.summary.errorCount} error(s), ${result.summary.warningCount} warning(s).`);
}

export function activate(context: vscode.ExtensionContext): void {
  collection = vscode.languages.createDiagnosticCollection("csharp-xray");
  context.subscriptions.push(collection);
  context.subscriptions.push(
    vscode.commands.registerCommand("csharpXray.scanActive", async () => {
      const uri = await select();
      if (uri) await scanUri(uri);
    }),
    vscode.commands.registerCommand("csharpXray.scanProject", scanProject),
    vscode.commands.registerCommand("csharpXray.repairActive", async () => {
      const uri = await select();
      if (!uri) return;
      await vscode.window.activeTextEditor?.document.save();
      const result = await repairCsharp(uri.fsPath, { maxBytes: vscode.workspace.getConfiguration("csharpXray", uri).get<number>("maxBytes", 4 * 1024 * 1024) });
      update(uri, result.after);
      void vscode.window.showInformationMessage(result.modified
        ? `CSHARP-X-RAY applied ${result.actions.length} safe repair(s).`
        : result.guard.allowed
          ? "CSHARP-X-RAY found no eligible repair."
          : `CSHARP-X-RAY rejected the repair: ${result.guard.violations.join(" ")}`);
    }),
    vscode.commands.registerCommand("csharpXray.copyAiReport", async () => {
      const result = await latest();
      if (result) await vscode.env.clipboard.writeText(JSON.stringify(result, null, 2));
    }),
    vscode.commands.registerCommand("csharpXray.saveAiReport", async () => {
      const result = await latest();
      if (!result) return;
      const target = await vscode.window.showSaveDialog({ filters: { JSON: ["json"], Markdown: ["md"], SARIF: ["sarif"] }, saveLabel: "Save CSHARP-X-RAY Report" });
      if (!target) return;
      const output = target.fsPath.toLowerCase().endsWith(".md")
        ? renderScanMarkdown(result)
        : target.fsPath.toLowerCase().endsWith(".sarif")
          ? JSON.stringify(toSarif(result), null, 2)
          : JSON.stringify(result, null, 2);
      await vscode.workspace.fs.writeFile(target, Buffer.from(output, "utf8"));
      await vscode.window.showTextDocument(target);
    }),
    vscode.commands.registerCommand("csharpXray.copyMcpConfig", async () => {
      const serverPath = context.asAbsolutePath(path.join("dist", "mcp.cjs"));
      await vscode.env.clipboard.writeText(JSON.stringify({ servers: { "csharp-xray": { type: "stdio", command: process.execPath, args: [serverPath] } } }, null, 2));
    }),
    vscode.commands.registerCommand("csharpXray.verifyChange", async () => {
      const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (!root) return;
      const result = (await verifyCsharpChange(root)).scan;
      updateProjectDiagnostics(result);
      cache.set(path.join(root, "csharp-xray-change.json"), result);
      void vscode.window.showInformationMessage(`CSHARP-X-RAY found ${result.summary.errorCount} error(s) and ${result.summary.warningCount} warning(s) on changed C# lines.`);
    }),
    vscode.commands.registerCommand("csharpXray.saveSarif", async () => {
      const result = await latest();
      if (!result) return;
      const target = await vscode.window.showSaveDialog({ filters: { SARIF: ["sarif"] }, saveLabel: "Save CSHARP-X-RAY SARIF" });
      if (target) await vscode.workspace.fs.writeFile(target, Buffer.from(JSON.stringify(toSarif(result), null, 2), "utf8"));
    }),
    vscode.languages.registerCodeActionsProvider(["csharp", "xml"], {
      provideCodeActions(document, _actionRange, actionContext) {
        if (!supported(document.uri)) return [];
        const result = cache.get(document.uri.fsPath);
        if (!result) return [];
        const actions: vscode.CodeAction[] = [];
        for (const diagnostic of actionContext.diagnostics) {
          if (diagnostic.source !== "CSHARP-X-RAY") continue;
          const finding = result.anomalies.find((item) => item.code === String(diagnostic.code)
            && (item.location?.line ?? 1) === diagnostic.range.start.line + 1
            && (item.location?.column ?? 1) === diagnostic.range.start.character + 1);
          for (const patch of finding?.suggestedPatches ?? []) {
            const start = patch.arguments.start;
            const end = patch.arguments.end;
            const replacement = patch.arguments.replacement;
            if (typeof start !== "number" || typeof end !== "number" || typeof replacement !== "string") continue;
            const action = new vscode.CodeAction(`CSHARP-X-RAY: ${patch.rationale}`, vscode.CodeActionKind.QuickFix);
            const edit = new vscode.WorkspaceEdit();
            edit.replace(document.uri, new vscode.Range(document.positionAt(start), document.positionAt(end)), replacement);
            action.edit = edit;
            action.diagnostics = [diagnostic];
            action.isPreferred = true;
            actions.push(action);
          }
        }
        return actions;
      }
    }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] })
  );

  const provider: vscode.McpServerDefinitionProvider<vscode.McpStdioServerDefinition> = {
    provideMcpServerDefinitions: () => [new vscode.McpStdioServerDefinition(
      "CSHARP-X-RAY",
      process.execPath,
      [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
      {
        ELECTRON_RUN_AS_NODE: "1",
        CSX_WORKSPACE_ROOT: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? ""
      },
      String(context.extension.packageJSON.version)
    )]
  };
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider("csharp-xray.local", provider));

  const watcher = vscode.workspace.createFileSystemWatcher("**/*.{cs,csproj,config}");
  context.subscriptions.push(
    watcher,
    watcher.onDidChange((uri) => {
      if (vscode.workspace.getConfiguration("csharpXray", uri).get<boolean>("autoScanOnSave", true)) void scanUri(uri, true);
    }),
    watcher.onDidCreate((uri) => void scanUri(uri, true)),
    watcher.onDidDelete((uri) => { collection.delete(uri); cache.delete(uri.fsPath); }),
    vscode.workspace.onDidOpenTextDocument((document) => {
      if (document.uri.scheme === "file" && supported(document.uri)) void scanUri(document.uri, true);
    })
  );
  for (const document of vscode.workspace.textDocuments) {
    if (document.uri.scheme === "file" && supported(document.uri)) void scanUri(document.uri, true);
  }
}

export function deactivate(): void {
  cache.clear();
}
