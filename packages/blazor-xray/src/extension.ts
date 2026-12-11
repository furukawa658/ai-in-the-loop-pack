import path from "node:path";
import * as vscode from "vscode";
import { renderScanMarkdown, type ScanResult, type XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { inspectBlazorImpact, inspectBlazorMap, scanBlazorProject } from "./project.js";
import { repairBlazor, repairBlazorTarget } from "./repair.js";
import { scaffoldBlazor } from "./scaffold.js";
import { isSupportedBlazorFile, scanBlazor } from "./scanner.js";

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

function update(uri: vscode.Uri, result: ScanResult): void {
  cache.set(uri.fsPath, result);
  const document = vscode.workspace.textDocuments.find((item) => item.uri.toString() === uri.toString());
  collection.set(uri, result.anomalies.map((item) => {
    const diagnostic = new vscode.Diagnostic(document ? range(document, item) : new vscode.Range(0, 0, 0, 1), `[${item.code}] ${item.message}`, severity(item.severity));
    diagnostic.source = "BLAZOR-X-RAY";
    diagnostic.code = item.code;
    return diagnostic;
  }));
}

function options(uri?: vscode.Uri) {
  const configuration = vscode.workspace.getConfiguration("blazorXray", uri);
  return {
    maxBytes: configuration.get<number>("maxBytes", 4 * 1024 * 1024),
    maxFiles: configuration.get<number>("maxFiles", 1000),
    defaultRenderMode: configuration.get<"InteractiveServer" | "InteractiveWebAssembly" | "InteractiveAuto">("defaultRenderMode", "InteractiveServer")
  };
}

async function scanUri(uri: vscode.Uri, silent = false): Promise<ScanResult | undefined> {
  try {
    const result = await scanBlazor(uri.fsPath, options(uri));
    update(uri, result);
    if (!silent) void vscode.window.showInformationMessage(`BLAZOR-X-RAY: ${result.summary.errorCount} error(s), ${result.summary.warningCount} warning(s)`);
    return result;
  } catch (error: unknown) {
    if (!silent) void vscode.window.showErrorMessage(`BLAZOR-X-RAY: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

async function select(): Promise<vscode.Uri | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
  if (active && isSupportedBlazorFile(active.fsPath)) return active;
  return (await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    filters: { "Blazor source files": ["razor", "cs", "css"] },
    title: "Select a Blazor source file for BLAZOR-X-RAY"
  }))?.[0];
}

async function scanProject(): Promise<ScanResult | undefined> {
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!root) { void vscode.window.showWarningMessage("BLAZOR-X-RAY requires an open workspace to scan a project."); return undefined; }
  const result = (await scanBlazorProject(root, options())).scan;
  for (const [unitIndex, unit] of result.units.entries()) {
    const anomalies = result.anomalies.filter((item) => item.unitIndex === unitIndex);
    update(vscode.Uri.file(unit.sourcePath), {
      ...result,
      units: [unit],
      anomalies,
      summary: {
        targetCount: 1,
        errorCount: anomalies.filter((item) => item.severity === "error").length,
        warningCount: anomalies.filter((item) => item.severity === "warning").length,
        infoCount: anomalies.filter((item) => item.severity === "info").length
      }
    });
  }
  cache.set(path.join(root, "blazor-xray-project.json"), result);
  void vscode.window.showInformationMessage(`BLAZOR-X-RAY scanned ${result.summary.targetCount} file(s): ${result.summary.errorCount} error(s), ${result.summary.warningCount} warning(s).`);
  return result;
}

async function latest(): Promise<ScanResult | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
  if (active && cache.has(active.fsPath)) return cache.get(active.fsPath);
  const selected = await select();
  return selected ? scanUri(selected) : undefined;
}

function toolResult(value: unknown): vscode.LanguageModelToolResult {
  return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(JSON.stringify(value, null, 2))]);
}

function rootPath(input: { rootDir?: string }): string {
  return input.rootDir?.trim() || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || "";
}

export function activate(context: vscode.ExtensionContext): void {
  collection = vscode.languages.createDiagnosticCollection("blazor-xray");
  context.subscriptions.push(collection);
  context.subscriptions.push(
    vscode.commands.registerCommand("blazorXray.scanActive", async () => { const uri = await select(); if (uri) await scanUri(uri); }),
    vscode.commands.registerCommand("blazorXray.scanProject", scanProject),
    vscode.commands.registerCommand("blazorXray.repairActive", async () => {
      const uri = await select();
      if (!uri) return;
      await vscode.window.activeTextEditor?.document.save();
      const result = await repairBlazor(uri.fsPath, options(uri));
      update(uri, result.after);
      void vscode.window.showInformationMessage(result.modified
        ? `BLAZOR-X-RAY applied ${result.actions.length} safe repair(s).`
        : result.guard.allowed ? "BLAZOR-X-RAY found no eligible repair." : `BLAZOR-X-RAY rejected the repair: ${result.guard.violations.join(" ")}`);
    }),
    vscode.commands.registerCommand("blazorXray.copyAiReport", async () => { const result = await latest(); if (result) await vscode.env.clipboard.writeText(JSON.stringify(result, null, 2)); }),
    vscode.commands.registerCommand("blazorXray.saveAiReport", async () => {
      const result = await latest();
      if (!result) return;
      const target = await vscode.window.showSaveDialog({ filters: { JSON: ["json"], Markdown: ["md"] }, saveLabel: "Save BLAZOR-X-RAY Report" });
      if (!target) return;
      await vscode.workspace.fs.writeFile(target, Buffer.from(target.fsPath.toLowerCase().endsWith(".md") ? renderScanMarkdown(result) : JSON.stringify(result, null, 2), "utf8"));
      await vscode.window.showTextDocument(target);
    }),
    vscode.commands.registerCommand("blazorXray.copyMcpConfig", async () => {
      const serverPath = context.asAbsolutePath(path.join("dist", "mcp.cjs"));
      await vscode.env.clipboard.writeText(JSON.stringify({ servers: { "blazor-xray": { type: "stdio", command: process.execPath, args: [serverPath] } } }, null, 2));
    }),
    vscode.languages.registerCodeActionsProvider(["razor", "csharp", "css"], {
      provideCodeActions(document, _actionRange, actionContext) {
        if (!isSupportedBlazorFile(document.uri.fsPath)) return [];
        const result = cache.get(document.uri.fsPath);
        if (!result) return [];
        const actions: vscode.CodeAction[] = [];
        for (const diagnostic of actionContext.diagnostics) {
          if (diagnostic.source !== "BLAZOR-X-RAY") continue;
          const anomaly = result.anomalies.find((item) => item.code === String(diagnostic.code) && (item.location?.line ?? 1) === diagnostic.range.start.line + 1);
          for (const patch of anomaly?.suggestedPatches ?? []) {
            const start = patch.arguments.start;
            const end = patch.arguments.end;
            const replacement = patch.arguments.replacement;
            if (typeof start !== "number" || typeof end !== "number" || typeof replacement !== "string") continue;
            const action = new vscode.CodeAction(`BLAZOR-X-RAY: ${patch.rationale}`, vscode.CodeActionKind.QuickFix);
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
      "BLAZOR-X-RAY",
      process.execPath,
      [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
      { ELECTRON_RUN_AS_NODE: "1", BLZ_WORKSPACE_ROOT: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "" },
      String(context.extension.packageJSON.version)
    )]
  };
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider("blazor-xray.local", provider));

  context.subscriptions.push(
    vscode.lm.registerTool<{ targetPath: string; maxFiles?: number }>("blazorx_scan", {
      prepareInvocation: (invocation) => ({ invocationMessage: `BLAZOR-X-RAY: scanning ${invocation.input.targetPath}` }),
      invoke: async (invocation) => {
        const target = vscode.Uri.file(invocation.input.targetPath);
        const information = await vscode.workspace.fs.stat(target);
        return toolResult(information.type === vscode.FileType.Directory
          ? (await scanBlazorProject(invocation.input.targetPath, options())).scan
          : await scanBlazor(invocation.input.targetPath, options()));
      }
    }),
    vscode.lm.registerTool<{ targetPath: string }>("blazorx_heal", {
      prepareInvocation: (invocation) => ({ invocationMessage: `BLAZOR-X-RAY: healing ${invocation.input.targetPath}` }),
      invoke: async (invocation) => toolResult(await repairBlazorTarget(invocation.input.targetPath, options()))
    }),
    vscode.lm.registerTool<{ rootDir?: string }>("blazorx_map", {
      prepareInvocation: () => ({ invocationMessage: "BLAZOR-X-RAY: mapping component topology" }),
      invoke: async (invocation) => toolResult(await inspectBlazorMap(rootPath(invocation.input), options()))
    }),
    vscode.lm.registerTool<{ rootDir?: string; component: string }>("blazorx_impact", {
      prepareInvocation: (invocation) => ({ invocationMessage: `BLAZOR-X-RAY: analyzing impact for ${invocation.input.component}` }),
      invoke: async (invocation) => toolResult(await inspectBlazorImpact(rootPath(invocation.input), invocation.input.component, options()))
    }),
    vscode.lm.registerTool<{ directory: string; componentName: string; route: string; overwrite?: boolean }>("blazorx_scaffold", {
      prepareInvocation: (invocation) => ({ invocationMessage: `BLAZOR-X-RAY: scaffolding ${invocation.input.componentName}` }),
      invoke: async (invocation) => toolResult(await scaffoldBlazor(invocation.input.directory, invocation.input.componentName, invocation.input.route, invocation.input.overwrite === true))
    })
  );

  const watcher = vscode.workspace.createFileSystemWatcher("**/*.{razor,cs,css}");
  context.subscriptions.push(
    watcher,
    watcher.onDidChange((uri) => { if (isSupportedBlazorFile(uri.fsPath) && vscode.workspace.getConfiguration("blazorXray", uri).get<boolean>("autoScanOnSave", true)) void scanUri(uri, true); }),
    watcher.onDidCreate((uri) => { if (isSupportedBlazorFile(uri.fsPath)) void scanUri(uri, true); }),
    watcher.onDidDelete((uri) => { collection.delete(uri); cache.delete(uri.fsPath); }),
    vscode.workspace.onDidOpenTextDocument((document) => { if (document.uri.scheme === "file" && isSupportedBlazorFile(document.uri.fsPath)) void scanUri(document.uri, true); })
  );
  for (const document of vscode.workspace.textDocuments) {
    if (document.uri.scheme === "file" && isSupportedBlazorFile(document.uri.fsPath)) void scanUri(document.uri, true);
  }
}

export function deactivate(): void {
  cache.clear();
}
