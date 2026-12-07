import * as vscode from "vscode";
import path from "node:path";
import { renderScanMarkdown, type ScanResult, type XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { repairMdx, scanMdx, type MdxScanOptions } from "./scanner.js";

const cache = new Map<string, ScanResult>();
let collection: vscode.DiagnosticCollection;

function options(uri: vscode.Uri): MdxScanOptions {
  const configuration = vscode.workspace.getConfiguration("mdxXray", uri);
  return {
    maxBytes: configuration.get<number>("maxBytes", 2 * 1024 * 1024),
    requiredFrontmatterKeys: configuration.get<string[]>("requiredFrontmatterKeys", ["title"]),
    globalComponents: configuration.get<string[]>("globalComponents", [])
  };
}

function severity(value: XrayAnomaly["severity"]): vscode.DiagnosticSeverity {
  if (value === "error") return vscode.DiagnosticSeverity.Error;
  if (value === "warning") return vscode.DiagnosticSeverity.Warning;
  return vscode.DiagnosticSeverity.Information;
}

function range(document: vscode.TextDocument, anomaly: XrayAnomaly): vscode.Range {
  const line = Math.max(0, Math.min((anomaly.location?.line ?? 1) - 1, document.lineCount - 1));
  const column = Math.max(0, Math.min((anomaly.location?.column ?? 1) - 1, document.lineAt(line).text.length));
  const endColumn = Math.max(column + 1, document.lineAt(line).text.length);
  return new vscode.Range(line, column, line, endColumn);
}

function update(uri: vscode.Uri, result: ScanResult): void {
  cache.set(uri.fsPath, result);
  const diagnostics = result.anomalies.map((anomaly) => {
    const diagnostic = new vscode.Diagnostic(
      new vscode.Range(0, 0, 0, 1),
      `[${anomaly.code}] ${anomaly.message}`,
      severity(anomaly.severity)
    );
    diagnostic.source = "MDX-X-RAY";
    diagnostic.code = anomaly.code;
    return diagnostic;
  });
  const document = vscode.workspace.textDocuments.find((item) => item.uri.toString() === uri.toString());
  if (document) {
    diagnostics.forEach((diagnostic, index) => { diagnostic.range = range(document, result.anomalies[index]!); });
  }
  collection.set(uri, diagnostics);
}

function supported(uri: vscode.Uri): boolean {
  return path.extname(uri.fsPath).toLowerCase() === ".mdx";
}

async function select(): Promise<vscode.Uri | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
  if (active && supported(active)) return active;
  return (await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    filters: { MDX: ["mdx"] },
    title: "Select an MDX file for MDX-X-RAY"
  }))?.[0];
}

async function scanUri(uri: vscode.Uri, silent = false): Promise<ScanResult | undefined> {
  try {
    const result = await scanMdx(uri.fsPath, options(uri));
    update(uri, result);
    if (!silent) {
      void vscode.window.showInformationMessage(
        `MDX-X-RAY: ${result.summary.errorCount} error(s), ${result.summary.warningCount} warning(s)`
      );
    }
    return result;
  } catch (error: unknown) {
    void vscode.window.showErrorMessage(`MDX-X-RAY: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

async function latest(): Promise<ScanResult | undefined> {
  const uri = vscode.window.activeTextEditor?.document.uri;
  if (uri && cache.has(uri.fsPath)) return cache.get(uri.fsPath);
  const selected = await select();
  return selected ? scanUri(selected) : undefined;
}

async function scanWorkspace(): Promise<void> {
  const files = await vscode.workspace.findFiles("**/*.mdx", "**/{node_modules,dist,dist-ts,.git}/**", 200);
  for (const file of files) await scanUri(file, true);
  void vscode.window.showInformationMessage(`MDX-X-RAY scanned ${files.length} MDX file(s).`);
}

export function activate(context: vscode.ExtensionContext): void {
  collection = vscode.languages.createDiagnosticCollection("mdx-xray");
  context.subscriptions.push(collection);
  context.subscriptions.push(
    vscode.commands.registerCommand("mdxXray.scanActive", async () => {
      const uri = await select();
      if (uri) await scanUri(uri);
    }),
    vscode.commands.registerCommand("mdxXray.scanWorkspace", scanWorkspace),
    vscode.commands.registerCommand("mdxXray.repairActive", async () => {
      const uri = await select();
      if (!uri) return;
      const result = await repairMdx(uri.fsPath, options(uri));
      update(uri, result.after);
      void vscode.window.showInformationMessage(
        result.modified ? `MDX-X-RAY applied ${result.actions.length} bounded repair(s).` : "MDX-X-RAY found no eligible repair."
      );
    }),
    vscode.commands.registerCommand("mdxXray.copyAiReport", async () => {
      const result = await latest();
      if (result) await vscode.env.clipboard.writeText(JSON.stringify(result, null, 2));
    }),
    vscode.commands.registerCommand("mdxXray.saveAiReport", async () => {
      const result = await latest();
      if (!result) return;
      const target = await vscode.window.showSaveDialog({
        filters: { JSON: ["json"], Markdown: ["md"] },
        saveLabel: "Save MDX-X-RAY Report"
      });
      if (!target) return;
      const content = target.fsPath.toLowerCase().endsWith(".md")
        ? renderScanMarkdown(result)
        : JSON.stringify(result, null, 2);
      await vscode.workspace.fs.writeFile(target, Buffer.from(content, "utf8"));
      await vscode.window.showTextDocument(target);
    }),
    vscode.commands.registerCommand("mdxXray.copyMcpConfig", async () => {
      const serverPath = context.asAbsolutePath(path.join("dist", "mcp.cjs"));
      await vscode.env.clipboard.writeText(JSON.stringify({
        servers: { "mdx-xray": { type: "stdio", command: process.execPath, args: [serverPath] } }
      }, null, 2));
    }),
    vscode.languages.registerCodeActionsProvider(
      [{ language: "mdx" }, { pattern: "**/*.mdx" }],
      {
        provideCodeActions(document, actionRange, actionContext) {
          const result = cache.get(document.uri.fsPath);
          if (!result) return [];
          const actions: vscode.CodeAction[] = [];
          for (const diagnostic of actionContext.diagnostics) {
            if (diagnostic.source !== "MDX-X-RAY") continue;
            const anomaly = result.anomalies.find((item) => item.code === String(diagnostic.code)
              && (item.location?.line ?? 1) === diagnostic.range.start.line + 1);
            if (anomaly?.suggestedPatches?.some((patch) => patch.op === "insert-blank-line-after-opening-jsx")) {
              const fix = new vscode.CodeAction("MDX-X-RAY: insert required blank line", vscode.CodeActionKind.QuickFix);
              const edit = new vscode.WorkspaceEdit();
              edit.insert(document.uri, new vscode.Position(diagnostic.range.start.line + 1, 0), "\n");
              fix.edit = edit;
              fix.diagnostics = [diagnostic];
              fix.isPreferred = true;
              actions.push(fix);
            }
            const ignore = new vscode.CodeAction(`MDX-X-RAY: ignore ${String(diagnostic.code)}`, vscode.CodeActionKind.QuickFix);
            const edit = new vscode.WorkspaceEdit();
            edit.insert(document.uri, new vscode.Position(diagnostic.range.start.line, 0), `{/* mdx-ray-ignore ${String(diagnostic.code)} */}\n`);
            ignore.edit = edit;
            ignore.diagnostics = [diagnostic];
            actions.push(ignore);
          }
          return actions;
        }
      },
      { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
    )
  );

  const provider: vscode.McpServerDefinitionProvider<vscode.McpStdioServerDefinition> = {
    provideMcpServerDefinitions: () => [new vscode.McpStdioServerDefinition(
      "MDX-X-RAY",
      process.execPath,
      [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
      {
        ELECTRON_RUN_AS_NODE: "1",
        MDXX_WORKSPACE_ROOT: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? ""
      },
      String(context.extension.packageJSON.version)
    )]
  };
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider("mdx-xray.local", provider));

  const watcher = vscode.workspace.createFileSystemWatcher("**/*.mdx");
  context.subscriptions.push(
    watcher,
    watcher.onDidChange((uri) => {
      if (vscode.workspace.getConfiguration("mdxXray", uri).get<boolean>("autoScanOnSave", true)) void scanUri(uri, true);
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
