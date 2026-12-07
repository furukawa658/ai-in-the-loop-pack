import * as vscode from "vscode";
import path from "node:path";
import { renderScanMarkdown, type ScanResult, type XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { repairPlaywright, scanPlaywright, type PlaywrightScanOptions } from "./scanner.js";

const cache = new Map<string, ScanResult>();
let collection: vscode.DiagnosticCollection;

function options(uri: vscode.Uri): PlaywrightScanOptions {
  const configuration = vscode.workspace.getConfiguration("playwrightXray", uri);
  return {
    maxBytes: configuration.get<number>("maxBytes", 2 * 1024 * 1024),
    maxDirectLocatorsInSpec: configuration.get<number>("maxDirectLocatorsInSpec", 3),
    maxAllowedTimeoutMs: configuration.get<number>("maxAllowedTimeoutMs", 10_000)
  };
}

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
  const endColumn = endLine === startLine ? Math.max(startColumn + 1, rawEndColumn) : rawEndColumn;
  return new vscode.Range(startLine, startColumn, endLine, endColumn);
}

function supported(uri: vscode.Uri): boolean {
  return /\.(?:spec|test)\.[jt]sx?$/i.test(uri.fsPath);
}

function update(uri: vscode.Uri, result: ScanResult): void {
  cache.set(uri.fsPath, result);
  const document = vscode.workspace.textDocuments.find((item) => item.uri.toString() === uri.toString());
  const diagnostics = result.anomalies.map((item) => {
    const diagnostic = new vscode.Diagnostic(
      document ? range(document, item) : new vscode.Range(0, 0, 0, 1),
      `[${item.code}] ${item.message}`,
      severity(item.severity)
    );
    diagnostic.source = "PLAYWRIGHT-X-RAY";
    diagnostic.code = item.code;
    return diagnostic;
  });
  collection.set(uri, diagnostics);
}

async function scanUri(uri: vscode.Uri, silent = false): Promise<ScanResult | undefined> {
  try {
    const result = await scanPlaywright(uri.fsPath, options(uri));
    update(uri, result);
    if (!silent) {
      void vscode.window.showInformationMessage(
        `PLAYWRIGHT-X-RAY: ${result.summary.errorCount} error(s), ${result.summary.warningCount} warning(s)`
      );
    }
    return result;
  } catch (error: unknown) {
    void vscode.window.showErrorMessage(`PLAYWRIGHT-X-RAY: ${error instanceof Error ? error.message : String(error)}`);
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
    filters: { "Playwright tests": ["ts", "tsx", "js", "jsx"] },
    title: "Select a Playwright test for PLAYWRIGHT-X-RAY"
  }))?.[0];
}

async function latest(): Promise<ScanResult | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
  if (active && cache.has(active.fsPath)) return cache.get(active.fsPath);
  const selected = await select();
  return selected ? scanUri(selected) : undefined;
}

async function scanWorkspace(): Promise<void> {
  const files = await vscode.workspace.findFiles(
    "**/*.{spec,test}.{ts,tsx,js,jsx}",
    "**/{node_modules,dist,dist-ts,build,coverage,playwright-report,test-results,.git}/**",
    200
  );
  for (const file of files) await scanUri(file, true);
  void vscode.window.showInformationMessage(`PLAYWRIGHT-X-RAY scanned ${files.length} test file(s).`);
}

export function activate(context: vscode.ExtensionContext): void {
  collection = vscode.languages.createDiagnosticCollection("playwright-xray");
  context.subscriptions.push(collection);
  context.subscriptions.push(
    vscode.commands.registerCommand("playwrightXray.scanActive", async () => {
      const uri = await select();
      if (uri) await scanUri(uri);
    }),
    vscode.commands.registerCommand("playwrightXray.scanWorkspace", scanWorkspace),
    vscode.commands.registerCommand("playwrightXray.repairActive", async () => {
      const uri = await select();
      if (!uri) return;
      try {
        await vscode.window.activeTextEditor?.document.save();
        const result = await repairPlaywright(uri.fsPath, options(uri));
        update(uri, result.after);
        void vscode.window.showInformationMessage(
          result.guard.allowed && result.modified
            ? `PLAYWRIGHT-X-RAY applied ${result.actions.length} safe repair(s).`
            : result.guard.allowed
              ? "PLAYWRIGHT-X-RAY found no eligible repair."
              : `PLAYWRIGHT-X-RAY rejected the repair: ${result.guard.violations.join(" ")}`
        );
      } catch (error: unknown) {
        void vscode.window.showErrorMessage(
          `PLAYWRIGHT-X-RAY: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }),
    vscode.commands.registerCommand("playwrightXray.copyAiReport", async () => {
      const result = await latest();
      if (result) await vscode.env.clipboard.writeText(JSON.stringify(result, null, 2));
    }),
    vscode.commands.registerCommand("playwrightXray.saveAiReport", async () => {
      const result = await latest();
      if (!result) return;
      const target = await vscode.window.showSaveDialog({
        filters: { JSON: ["json"], Markdown: ["md"] },
        saveLabel: "Save PLAYWRIGHT-X-RAY Report"
      });
      if (!target) return;
      const content = target.fsPath.toLowerCase().endsWith(".md")
        ? renderScanMarkdown(result)
        : JSON.stringify(result, null, 2);
      await vscode.workspace.fs.writeFile(target, Buffer.from(content, "utf8"));
      await vscode.window.showTextDocument(target);
    }),
    vscode.commands.registerCommand("playwrightXray.copyMcpConfig", async () => {
      const serverPath = context.asAbsolutePath(path.join("dist", "mcp.cjs"));
      await vscode.env.clipboard.writeText(JSON.stringify({
        servers: { "playwright-xray": { type: "stdio", command: process.execPath, args: [serverPath] } }
      }, null, 2));
    }),
    vscode.languages.registerCodeActionsProvider(
      ["typescript", "typescriptreact", "javascript", "javascriptreact"],
      {
        provideCodeActions(document, actionRange, actionContext) {
          if (!supported(document.uri)) return [];
          const result = cache.get(document.uri.fsPath);
          if (!result) return [];
          const actions: vscode.CodeAction[] = [];
          for (const diagnostic of actionContext.diagnostics) {
            if (diagnostic.source !== "PLAYWRIGHT-X-RAY") continue;
            const item = result.anomalies.find((value) => value.code === String(diagnostic.code)
              && (value.location?.line ?? 1) === diagnostic.range.start.line + 1
              && (value.location?.column ?? 1) === diagnostic.range.start.character + 1);
            for (const candidate of item?.suggestedPatches ?? []) {
              const start = candidate.arguments.start;
              const end = candidate.arguments.end;
              const replacement = candidate.arguments.replacement;
              if (typeof start !== "number" || typeof end !== "number" || typeof replacement !== "string") continue;
              const action = new vscode.CodeAction(
                `PLAYWRIGHT-X-RAY: ${candidate.rationale}`,
                vscode.CodeActionKind.QuickFix
              );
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
      },
      { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
    )
  );

  const provider: vscode.McpServerDefinitionProvider<vscode.McpStdioServerDefinition> = {
    provideMcpServerDefinitions: () => [new vscode.McpStdioServerDefinition(
      "PLAYWRIGHT-X-RAY",
      process.execPath,
      [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
      {
        ELECTRON_RUN_AS_NODE: "1",
        PWX_WORKSPACE_ROOT: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? ""
      },
      String(context.extension.packageJSON.version)
    )]
  };
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider("playwright-xray.local", provider));

  const watcher = vscode.workspace.createFileSystemWatcher("**/*.{spec,test}.{ts,tsx,js,jsx}");
  context.subscriptions.push(
    watcher,
    watcher.onDidChange((uri) => {
      if (vscode.workspace.getConfiguration("playwrightXray", uri).get<boolean>("autoScanOnSave", true)) void scanUri(uri, true);
    }),
    watcher.onDidCreate((uri) => { void scanUri(uri, true); }),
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
