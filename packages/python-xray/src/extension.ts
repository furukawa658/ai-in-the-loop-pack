import { readFileSync } from "node:fs";
import path from "node:path";
import * as vscode from "vscode";
import type { ScanResult, XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { healPython } from "./heal.js";
import { runPythonImpact } from "./impact.js";
import { runPythonMap } from "./map.js";
import { runPythonScaffold } from "./scaffold.js";
import { scanPython } from "./scanner.js";

const scans = new Map<string, ScanResult>();
let collection: vscode.DiagnosticCollection;

function workspaceRoot(uri?: vscode.Uri): string | undefined {
  const folder = uri ? vscode.workspace.getWorkspaceFolder(uri) : vscode.workspace.workspaceFolders?.[0];
  return folder?.uri.fsPath;
}

function resolvePath(value: string, uri?: vscode.Uri): string {
  return path.isAbsolute(value) ? value : path.resolve(workspaceRoot(uri) ?? "", value);
}

function severity(value: XrayAnomaly["severity"]): vscode.DiagnosticSeverity {
  if (value === "error") return vscode.DiagnosticSeverity.Error;
  if (value === "warning") return vscode.DiagnosticSeverity.Warning;
  return vscode.DiagnosticSeverity.Information;
}

function diagnosticRange(anomaly: XrayAnomaly, document?: vscode.TextDocument): vscode.Range {
  const line = Math.max(0, (anomaly.location?.line ?? 1) - 1);
  if (!document) return new vscode.Range(line, Math.max(0, (anomaly.location?.column ?? 1) - 1), Math.max(line, (anomaly.location?.endLine ?? line + 1) - 1), Math.max(1, anomaly.location?.endColumn ?? 2) - 1);
  const boundedLine = Math.min(line, document.lineCount - 1);
  const column = Math.min(Math.max(0, (anomaly.location?.column ?? 1) - 1), document.lineAt(boundedLine).text.length);
  const endLine = Math.min(Math.max(boundedLine, (anomaly.location?.endLine ?? boundedLine + 1) - 1), document.lineCount - 1);
  const endColumn = Math.max(column + 1, Math.min(anomaly.location?.endColumn ?? column + 2, document.lineAt(endLine).text.length));
  return new vscode.Range(boundedLine, column, endLine, endColumn);
}

function updateDiagnostics(scan: ScanResult, clear = false): void {
  if (clear) {
    collection.clear();
    scans.clear();
  }
  for (const unit of scan.units) {
    scans.set(unit.sourcePath, scan);
    const uri = vscode.Uri.file(unit.sourcePath);
    const document = vscode.workspace.textDocuments.find((item) => item.uri.toString() === uri.toString());
    const entries = scan.anomalies.filter((anomaly) => anomaly.targetIds.includes(unit.sourcePath));
    collection.set(uri, entries.map((anomaly) => {
      const diagnostic = new vscode.Diagnostic(
        diagnosticRange(anomaly, document),
        `[${anomaly.code}] ${anomaly.message}`,
        severity(anomaly.severity)
      );
      diagnostic.source = "PYTHON-X-RAY";
      diagnostic.code = anomaly.code;
      return diagnostic;
    }));
  }
}

async function scanTarget(targetPath: string, uri?: vscode.Uri, silent = false): Promise<ScanResult | undefined> {
  try {
    const maxFiles = vscode.workspace.getConfiguration("pythonXray", uri).get<number>("maxFiles", 500);
    const scan = await scanPython(targetPath, { maxFiles });
    updateDiagnostics(scan, !targetPath.toLowerCase().endsWith(".py"));
    if (!silent) void vscode.window.showInformationMessage(`PYTHON-X-RAY: ${scan.summary.errorCount} error(s), ${scan.summary.warningCount} warning(s).`);
    return scan;
  } catch (error: unknown) {
    void vscode.window.showErrorMessage(`PYTHON-X-RAY: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

function latestScan(uri?: vscode.Uri): ScanResult | undefined {
  const file = uri?.fsPath ?? vscode.window.activeTextEditor?.document.uri.fsPath;
  return file ? scans.get(file) : scans.values().next().value;
}

function positionAt(source: string, sourceOffset: number): vscode.Position {
  const prefix = source.slice(0, Math.max(0, Math.min(sourceOffset, source.length)));
  const lines = prefix.split("\n");
  return new vscode.Position(lines.length - 1, lines.at(-1)?.length ?? 0);
}

export function activate(context: vscode.ExtensionContext): void {
  collection = vscode.languages.createDiagnosticCollection("python-xray");
  context.subscriptions.push(collection);

  context.subscriptions.push(
    vscode.commands.registerCommand("pythonXray.scanActive", async () => {
      const document = vscode.window.activeTextEditor?.document;
      if (!document || document.languageId !== "python" || document.uri.scheme !== "file") {
        void vscode.window.showWarningMessage("PYTHON-X-RAY requires an active Python file.");
        return;
      }
      await scanTarget(document.uri.fsPath, document.uri);
    }),
    vscode.commands.registerCommand("pythonXray.scanWorkspace", async () => {
      const root = workspaceRoot();
      if (!root) return;
      await scanTarget(root);
    }),
    vscode.commands.registerCommand("pythonXray.healActive", async () => {
      const document = vscode.window.activeTextEditor?.document;
      if (!document || document.languageId !== "python" || document.uri.scheme !== "file") return;
      await document.save();
      const result = await healPython(document.uri.fsPath, {
        maxRounds: vscode.workspace.getConfiguration("pythonXray", document.uri).get<number>("maxRounds", 3)
      });
      updateDiagnostics(result.after, false);
      void vscode.window.showInformationMessage(`PYTHON-X-RAY applied ${result.totalApplied} safe repair(s).`);
    }),
    vscode.commands.registerCommand("pythonXray.healWorkspace", async () => {
      const root = workspaceRoot();
      if (!root) return;
      await vscode.workspace.saveAll(false);
      const result = await healPython(root, {
        maxRounds: vscode.workspace.getConfiguration("pythonXray").get<number>("maxRounds", 3)
      });
      updateDiagnostics(result.after, true);
      void vscode.window.showInformationMessage(`PYTHON-X-RAY applied ${result.totalApplied} safe repair(s).`);
    }),
    vscode.commands.registerCommand("pythonXray.copyAiReport", async () => {
      const scan = latestScan();
      if (!scan) {
        void vscode.window.showInformationMessage("PYTHON-X-RAY: run a scan first.");
        return;
      }
      await vscode.env.clipboard.writeText(JSON.stringify(scan, null, 2));
    }),
    vscode.commands.registerCommand("pythonXray.copyMcpConfig", async () => {
      const server = context.asAbsolutePath(path.join("dist", "mcp.cjs"));
      const root = workspaceRoot() ?? "";
      await vscode.env.clipboard.writeText(JSON.stringify({ servers: { "python-xray": { type: "stdio", command: process.execPath, args: [server], env: { ELECTRON_RUN_AS_NODE: "1", PYTHON_XRAY_WORKSPACE_ROOT: root } } } }, null, 2));
    })
  );

  context.subscriptions.push(vscode.languages.registerCodeActionsProvider({ language: "python" }, {
    provideCodeActions(document, _range, actionContext) {
      const scan = scans.get(document.uri.fsPath);
      if (!scan) return [];
      const actions: vscode.CodeAction[] = [];
      for (const diagnostic of actionContext.diagnostics) {
        if (diagnostic.source !== "PYTHON-X-RAY") continue;
        const anomaly = scan.anomalies.find((item) => item.code === String(diagnostic.code) && item.location?.line === diagnostic.range.start.line + 1);
        if (!anomaly?.suggestedPatches?.length) continue;
        const action = new vscode.CodeAction(`PYTHON-X-RAY: ${anomaly.suggestedPatches[0]?.rationale ?? "Apply safe repair"}`, vscode.CodeActionKind.QuickFix);
        const edit = new vscode.WorkspaceEdit();
        for (const patch of anomaly.suggestedPatches) {
          const file = typeof patch.arguments.file === "string" ? patch.arguments.file : document.uri.fsPath;
          const start = patch.arguments.start;
          const end = patch.arguments.end;
          const replacement = patch.arguments.replacement;
          if (typeof start !== "number" || typeof end !== "number" || typeof replacement !== "string") continue;
          const source = file === document.uri.fsPath ? document.getText() : readFileSync(file, "utf8");
          edit.replace(vscode.Uri.file(file), new vscode.Range(positionAt(source, start), positionAt(source, end)), replacement);
        }
        action.edit = edit;
        action.diagnostics = [diagnostic];
        action.isPreferred = true;
        actions.push(action);
      }
      return actions;
    }
  }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }));

  const provider: vscode.McpServerDefinitionProvider<vscode.McpStdioServerDefinition> = {
    provideMcpServerDefinitions: () => [new vscode.McpStdioServerDefinition(
      "PYTHON-X-RAY",
      process.execPath,
      [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
      {
        ELECTRON_RUN_AS_NODE: "1",
        PYTHON_XRAY_WORKSPACE_ROOT: workspaceRoot() ?? ""
      },
      String(context.extension.packageJSON.version)
    )]
  };
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider("python-xray.local", provider));

  context.subscriptions.push(
    vscode.lm.registerTool<{ path?: string; includePrivate?: boolean }>("pythonx_map", {
      invoke: async (invocation) => {
        const result = await runPythonMap({
          rootDir: resolvePath(invocation.input.path ?? "."),
          includePrivate: invocation.input.includePrivate === true,
          format: "compact"
        });
        return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(result.compactText)]);
      }
    }),
    vscode.lm.registerTool<{ symbol: string; path?: string; filePath?: string; maxDepth?: number }>("pythonx_impact", {
      invoke: async (invocation) => {
        const result = await runPythonImpact({
          rootDir: resolvePath(invocation.input.path ?? "."),
          symbol: invocation.input.symbol,
          filePath: invocation.input.filePath,
          maxDepth: invocation.input.maxDepth ?? 2
        });
        return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(result.compactText)]);
      }
    }),
    vscode.lm.registerTool<{ kind: "service" | "router" | "model" | "repository" | "cli" | "test"; name: string; targetPath?: string }>("pythonx_scaffold", {
      invoke: async (invocation) => {
        const result = await runPythonScaffold({
          rootDir: workspaceRoot() ?? "",
          kind: invocation.input.kind,
          name: invocation.input.name,
          targetPath: invocation.input.targetPath,
          dryRun: true
        });
        return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(`# ${result.suggestedPath}\n\n\`\`\`python\n${result.code}\n\`\`\``)]);
      }
    }),
    vscode.lm.registerTool<{ path: string }>("pythonx_scan", {
      invoke: async (invocation) => {
        const scan = await scanPython(resolvePath(invocation.input.path));
        updateDiagnostics(scan, !invocation.input.path.toLowerCase().endsWith(".py"));
        return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(JSON.stringify(scan, null, 2))]);
      }
    }),
    vscode.lm.registerTool<{ path: string; maxRounds?: number; dryRun?: boolean }>("pythonx_heal", {
      invoke: async (invocation) => {
        const result = await healPython(resolvePath(invocation.input.path), {
          maxRounds: invocation.input.maxRounds ?? 3,
          dryRun: invocation.input.dryRun === true
        });
        updateDiagnostics(result.after, !invocation.input.path.toLowerCase().endsWith(".py"));
        return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(JSON.stringify(result, null, 2))]);
      }
    })
  );

  context.subscriptions.push(vscode.workspace.onDidSaveTextDocument((document) => {
    if (document.languageId === "python" && vscode.workspace.getConfiguration("pythonXray", document.uri).get<boolean>("autoScanOnSave", true)) {
      void scanTarget(document.uri.fsPath, document.uri, true);
    }
  }));
}

export function deactivate(): void {
  scans.clear();
}
