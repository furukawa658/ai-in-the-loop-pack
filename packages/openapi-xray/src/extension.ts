import { readFile } from "node:fs/promises";
import path from "node:path";
import * as vscode from "vscode";
import type { ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { repairOpenApi } from "./repair.js";
import { scanOpenApiContent } from "./scanner.js";

let diagnostics: vscode.DiagnosticCollection;
const reports = new Map<string, ReturnType<typeof scanOpenApiContent>["internals"]>();

function isOpenApiDocument(document: vscode.TextDocument): boolean {
  if (!/\.(?:ya?ml|json|jsonc)$/i.test(document.fileName)) return false;
  if (/(?:openapi|swagger|api-spec)[^/\\]*\.(?:ya?ml|json|jsonc)$/i.test(document.fileName)) return true;
  return /^\s*["']?openapi["']?\s*:\s*["']?3\./m.test(document.getText(new vscode.Range(0, 0, Math.min(30, document.lineCount), 0)));
}

function severity(value: XrayAnomaly["severity"]): vscode.DiagnosticSeverity {
  return value === "error" ? vscode.DiagnosticSeverity.Error : value === "warning" ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Information;
}

function range(anomaly: XrayAnomaly): vscode.Range {
  const startLine = Math.max(0, (anomaly.location?.line ?? 1) - 1);
  const startColumn = Math.max(0, (anomaly.location?.column ?? 1) - 1);
  return new vscode.Range(startLine, startColumn, Math.max(startLine, (anomaly.location?.endLine ?? startLine + 1) - 1), Math.max(startColumn + 1, (anomaly.location?.endColumn ?? startColumn + 2) - 1));
}

function update(document: vscode.TextDocument): ScanResult | undefined {
  if (!isOpenApiDocument(document)) return undefined;
  const scan = scanOpenApiContent(document.fileName, document.getText());
  reports.set(document.uri.toString(), scan.internals);
  diagnostics.set(document.uri, scan.result.anomalies.map((anomaly) => {
    const diagnostic = new vscode.Diagnostic(range(anomaly), `[${anomaly.code}] ${anomaly.message}`, severity(anomaly.severity));
    diagnostic.source = "OPENAPI-X-RAY";
    diagnostic.code = anomaly.code;
    return diagnostic;
  }));
  return scan.result;
}

async function activeDocument(): Promise<vscode.TextDocument | undefined> {
  const document = vscode.window.activeTextEditor?.document;
  if (document && isOpenApiDocument(document)) return document;
  void vscode.window.showWarningMessage("Open an OpenAPI YAML or JSON specification before running OPENAPI-X-RAY.");
  return undefined;
}

function quickFixes(document: vscode.TextDocument, context: vscode.CodeActionContext): vscode.CodeAction[] {
  const internal = reports.get(document.uri.toString());
  if (!internal) return [];
  const actions: vscode.CodeAction[] = [];
  for (const issue of internal.issues) {
    if (!issue.fix || !context.diagnostics.some((diagnostic) => diagnostic.source === "OPENAPI-X-RAY" && diagnostic.code === issue.anomaly.code)) continue;
    const action = new vscode.CodeAction(`OPENAPI-X-RAY: ${issue.fix.description}`, vscode.CodeActionKind.QuickFix);
    const edit = new vscode.WorkspaceEdit();
    const start = document.positionAt(issue.fix.start);
    const end = document.positionAt(issue.fix.end);
    edit.replace(document.uri, new vscode.Range(start, end), issue.fix.newText);
    action.edit = edit;
    action.isPreferred = true;
    action.diagnostics = context.diagnostics.filter((diagnostic) => diagnostic.code === issue.anomaly.code);
    actions.push(action);
  }
  return actions;
}

export function activate(context: vscode.ExtensionContext): void {
  diagnostics = vscode.languages.createDiagnosticCollection("openapi-xray");
  context.subscriptions.push(diagnostics);
  context.subscriptions.push(vscode.commands.registerCommand("openapiXray.scanActive", async () => {
    const document = await activeDocument();
    if (!document) return;
    const result = update(document);
    if (result) void vscode.window.showInformationMessage(`OPENAPI-X-RAY found ${result.summary.errorCount} error(s) and ${result.summary.warningCount} warning(s).`);
  }));
  context.subscriptions.push(vscode.commands.registerCommand("openapiXray.scanWorkspace", async () => {
    if (!vscode.workspace.workspaceFolders?.length) {
      void vscode.window.showWarningMessage("Open a workspace before scanning OpenAPI specifications.");
      return;
    }
    const files = await vscode.workspace.findFiles("**/*.{yaml,yml,json,jsonc}", "**/{node_modules,dist,out,build,bin,obj}/**", 2000);
    let scanned = 0;
    for (const uri of files) {
      const document = await vscode.workspace.openTextDocument(uri);
      if (!isOpenApiDocument(document)) continue;
      update(document);
      scanned += 1;
    }
    void vscode.window.showInformationMessage(`OPENAPI-X-RAY scanned ${scanned} OpenAPI specification(s).`);
  }));
  context.subscriptions.push(vscode.commands.registerCommand("openapiXray.healActive", async () => {
    const document = await activeDocument();
    if (!document) return;
    await document.save();
    const result = await repairOpenApi(document.fileName);
    if (result.modified) {
      const repairedText = await readFile(document.fileName, "utf8");
      const edit = new vscode.WorkspaceEdit();
      edit.replace(document.uri, new vscode.Range(new vscode.Position(0, 0), document.lineAt(document.lineCount - 1).range.end), repairedText);
      await vscode.workspace.applyEdit(edit);
    }
    update(document);
    void vscode.window.showInformationMessage(result.rolledBack
      ? "OPENAPI-X-RAY rolled back the repair because errors increased."
      : `OPENAPI-X-RAY applied ${result.actions.length} bounded edit(s).`);
  }));
  context.subscriptions.push(vscode.commands.registerCommand("openapiXray.copyMcpConfig", async () => {
    const configuration = {
      servers: {
        "openapi-xray": {
          type: "stdio",
          command: process.execPath,
          args: [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
          env: {
            ELECTRON_RUN_AS_NODE: "1",
            OPENAPIX_WORKSPACE_ROOT: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? ""
          }
        }
      }
    };
    await vscode.env.clipboard.writeText(`${JSON.stringify(configuration, null, 2)}\n`);
    void vscode.window.showInformationMessage("OPENAPI-X-RAY copied the MCP server configuration.");
  }));
  context.subscriptions.push(vscode.languages.registerCodeActionsProvider([{ language: "yaml" }, { language: "json" }, { language: "jsonc" }], { provideCodeActions: (document, _selection, codeContext) => quickFixes(document, codeContext) }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }));
  context.subscriptions.push(vscode.workspace.onDidOpenTextDocument(update));
  context.subscriptions.push(vscode.workspace.onDidSaveTextDocument((document) => {
    if (vscode.workspace.getConfiguration("openapiXray", document.uri).get<boolean>("autoScanOnSave", true)) update(document);
  }));
  vscode.workspace.textDocuments.forEach(update);

  const provider: vscode.McpServerDefinitionProvider<vscode.McpStdioServerDefinition> = {
    provideMcpServerDefinitions: () => [new vscode.McpStdioServerDefinition(
      "OPENAPI-X-RAY",
      process.execPath,
      [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
      { ELECTRON_RUN_AS_NODE: "1", OPENAPIX_WORKSPACE_ROOT: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "" },
      String(context.extension.packageJSON.version)
    )]
  };
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider("openapi-xray.local", provider));
}

export function deactivate(): void {
  reports.clear();
}
