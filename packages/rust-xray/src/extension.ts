import { readFileSync } from "node:fs";
import path from "node:path";
import * as vscode from "vscode";
import { renderScanMarkdown, type ScanResult, type XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { RustXrayAdapter } from "./adapter.js";
import { repairRust } from "./repair.js";
import { scanRust, type RustScanSnapshot } from "./scanner.js";

const diagnostics = new Map<string, RustScanSnapshot>();
let collection: vscode.DiagnosticCollection;
let contextRoot: string | undefined;

function configuredBinary(uri?: vscode.Uri): string | undefined {
  const value = vscode.workspace.getConfiguration("rustXray", uri).get<string>("binaryPath", "").trim();
  return value || undefined;
}

function addMissingDeps(uri?: vscode.Uri): boolean {
  return vscode.workspace.getConfiguration("rustXray", uri).get<boolean>("addMissingDeps", false);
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
  const endColumn = Math.max(0, Math.min((anomaly.location?.endColumn ?? startColumn + 2) - 1, document.lineAt(endLine).text.length));
  return new vscode.Range(startLine, startColumn, endLine, endLine === startLine ? Math.max(startColumn + 1, endColumn) : endColumn);
}

function update(snapshot: RustScanSnapshot, clear = false): void {
  if (clear) {
    collection.clear();
    diagnostics.clear();
  }
  for (const diagnostic of snapshot.scan.units) {
    const uri = vscode.Uri.file(diagnostic.sourcePath);
    diagnostics.set(uri.fsPath, snapshot);
    const document = vscode.workspace.textDocuments.find((item) => item.uri.toString() === uri.toString());
    const anomalies = snapshot.scan.anomalies.filter((item) => item.targetIds.includes(diagnostic.sourcePath));
    collection.set(uri, anomalies.map((item) => {
      const value = new vscode.Diagnostic(
        document ? range(document, item) : new vscode.Range(Math.max(0, (item.location?.line ?? 1) - 1), Math.max(0, (item.location?.column ?? 1) - 1), Math.max(0, (item.location?.endLine ?? 1) - 1), Math.max(0, (item.location?.endColumn ?? 2) - 1)),
        `[${item.code}] ${item.message}`,
        severity(item.severity)
      );
      value.source = "RUST-X-RAY";
      value.code = item.code;
      return value;
    }));
  }
}

async function scanTarget(targetPath: string, uri?: vscode.Uri, silent = false): Promise<RustScanSnapshot | undefined> {
  try {
    const snapshot = await scanRust(targetPath, {
      binaryPath: configuredBinary(uri),
      addMissingDeps: addMissingDeps(uri)
    }, contextRoot);
    update(snapshot, !targetPath.toLowerCase().endsWith(".rs"));
    if (!silent) void vscode.window.showInformationMessage(`RUST-X-RAY: ${snapshot.scan.summary.errorCount} error(s), ${snapshot.scan.summary.warningCount} warning(s).`);
    return snapshot;
  } catch (error: unknown) {
    void vscode.window.showErrorMessage(`RUST-X-RAY: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

async function scanActive(): Promise<void> {
  const document = vscode.window.activeTextEditor?.document;
  if (!document || document.languageId !== "rust" || document.uri.scheme !== "file") {
    void vscode.window.showWarningMessage("RUST-X-RAY requires an active Rust file.");
    return;
  }
  await scanTarget(document.uri.fsPath, document.uri);
}

async function scanWorkspace(): Promise<void> {
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!root) {
    void vscode.window.showWarningMessage("RUST-X-RAY requires an open workspace.");
    return;
  }
  await scanTarget(root, vscode.workspace.workspaceFolders?.[0]?.uri);
}

function latest(target?: string): ScanResult | undefined {
  if (target && diagnostics.has(target)) return diagnostics.get(target)?.scan;
  const active = vscode.window.activeTextEditor?.document.uri.fsPath;
  return active ? diagnostics.get(active)?.scan : diagnostics.values().next().value?.scan;
}

function bytePosition(source: string, byteOffset: number): vscode.Position {
  const bytes = Buffer.from(source, "utf8");
  const prefix = bytes.subarray(0, Math.max(0, Math.min(byteOffset, bytes.length))).toString("utf8");
  const lines = prefix.split("\n");
  return new vscode.Position(lines.length - 1, lines.at(-1)?.length ?? 0);
}

export function activate(context: vscode.ExtensionContext): void {
  contextRoot = context.extensionPath;
  collection = vscode.languages.createDiagnosticCollection("rust-xray");
  context.subscriptions.push(collection);

  context.subscriptions.push(
    vscode.commands.registerCommand("rustXray.scanActive", scanActive),
    vscode.commands.registerCommand("rustXray.scanWorkspace", scanWorkspace),
    vscode.commands.registerCommand("rustXray.healActive", async () => {
      const document = vscode.window.activeTextEditor?.document;
      if (!document || document.languageId !== "rust") return;
      await document.save();
      const result = await repairRust(document.uri.fsPath, {
        binaryPath: configuredBinary(document.uri),
        addMissingDeps: addMissingDeps(document.uri)
      }, context.extensionPath);
      update({ scan: result.after, report: { tool: "rust-xray", version: context.extension.packageJSON.version, filesScanned: result.after.summary.targetCount, diagnostics: [] } }, false);
      void vscode.window.showInformationMessage(`RUST-X-RAY applied ${result.actions.length} guarded repair rule(s).`);
    }),
    vscode.commands.registerCommand("rustXray.healWorkspace", async () => {
      const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (!root) return;
      await vscode.workspace.saveAll(false);
      const result = await repairRust(root, { binaryPath: configuredBinary(), addMissingDeps: addMissingDeps() }, context.extensionPath);
      await scanTarget(root);
      void vscode.window.showInformationMessage(`RUST-X-RAY applied ${result.actions.length} guarded repair rule(s).`);
    }),
    vscode.commands.registerCommand("rustXray.copyAiReport", async () => {
      const report = latest();
      if (!report) {
        void vscode.window.showInformationMessage("RUST-X-RAY: run a scan first.");
        return;
      }
      await vscode.env.clipboard.writeText(JSON.stringify(report, null, 2));
    }),
    vscode.commands.registerCommand("rustXray.copyMcpConfig", async () => {
      const mcpPath = context.asAbsolutePath(path.join("dist", "mcp.cjs"));
      const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "";
      await vscode.env.clipboard.writeText(JSON.stringify({ servers: { "rust-xray": { type: "stdio", command: process.execPath, args: [mcpPath], env: { ELECTRON_RUN_AS_NODE: "1", RUST_XRAY_EXTENSION_ROOT: context.extensionPath, RUST_XRAY_WORKSPACE_ROOT: root } } } }, null, 2));
    }),
    vscode.commands.registerCommand("rustXray.saveAiReport", async () => {
      const report = latest();
      if (!report) return;
      const target = await vscode.window.showSaveDialog({ filters: { JSON: ["json"], Markdown: ["md"] }, saveLabel: "Save RUST-X-RAY report" });
      if (!target) return;
      const text = target.fsPath.toLowerCase().endsWith(".md") ? renderScanMarkdown(report) : JSON.stringify(report, null, 2);
      await vscode.workspace.fs.writeFile(target, Buffer.from(text, "utf8"));
      await vscode.window.showTextDocument(target);
    }),
    vscode.languages.registerCodeActionsProvider({ language: "rust" }, {
      provideCodeActions(document, _range, actionContext) {
        const snapshot = diagnostics.get(document.uri.fsPath);
        if (!snapshot) return [];
        const actions: vscode.CodeAction[] = [];
        for (const diagnostic of actionContext.diagnostics) {
          if (diagnostic.source !== "RUST-X-RAY") continue;
          const finding = snapshot.scan.anomalies.find((item) =>
            item.code === String(diagnostic.code)
            && (item.location?.line ?? 1) === diagnostic.range.start.line + 1
            && (item.location?.column ?? 1) === diagnostic.range.start.character + 1
          );
          const patches = finding?.suggestedPatches;
          if (!patches?.length) continue;
          const action = new vscode.CodeAction(`RUST-X-RAY: ${patches[0]?.rationale ?? "Apply guarded repair"}`, vscode.CodeActionKind.QuickFix);
          const edit = new vscode.WorkspaceEdit();
          for (const patch of patches) {
            const file = typeof patch.arguments.file === "string" ? patch.arguments.file : document.uri.fsPath;
            const start = patch.arguments.start;
            const end = patch.arguments.end;
            const replacement = patch.arguments.replacement;
            if (typeof start !== "number" || typeof end !== "number" || typeof replacement !== "string") continue;
            const source = readFileSync(file, "utf8");
            edit.replace(vscode.Uri.file(file), new vscode.Range(bytePosition(source, start), bytePosition(source, end)), replacement);
          }
          action.edit = edit;
          action.diagnostics = [diagnostic];
          action.isPreferred = true;
          actions.push(action);
        }
        return actions;
      }
    }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] })
  );

  const provider: vscode.McpServerDefinitionProvider<vscode.McpStdioServerDefinition> = {
    provideMcpServerDefinitions: () => [new vscode.McpStdioServerDefinition(
      "RUST-X-RAY",
      process.execPath,
      [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
      {
        ELECTRON_RUN_AS_NODE: "1",
        RUST_XRAY_EXTENSION_ROOT: context.extensionPath,
        RUST_XRAY_WORKSPACE_ROOT: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? ""
      },
      String(context.extension.packageJSON.version)
    )]
  };
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider("rust-xray.local", provider));

  context.subscriptions.push(
    vscode.lm.registerTool<{ path: string; addMissingDeps?: boolean }>("rust_scan", {
      prepareInvocation: (invocation) => ({ invocationMessage: `RUST-X-RAY: scanning ${invocation.input.path}` }),
      invoke: async (invocation) => {
        const target = path.isAbsolute(invocation.input.path)
          ? invocation.input.path
          : path.resolve(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "", invocation.input.path);
        const result = await scanRust(target, { addMissingDeps: invocation.input.addMissingDeps === true, binaryPath: configuredBinary() }, context.extensionPath);
        update(result, !target.toLowerCase().endsWith(".rs"));
        return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(JSON.stringify(result.scan, null, 2))]);
      }
    }),
    vscode.lm.registerTool<{ path: string; rules?: string[]; addMissingDeps?: boolean }>("rust_heal", {
      prepareInvocation: (invocation) => ({ invocationMessage: `RUST-X-RAY: applying guarded repairs to ${invocation.input.path}` }),
      invoke: async (invocation) => {
        const target = path.isAbsolute(invocation.input.path)
          ? invocation.input.path
          : path.resolve(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "", invocation.input.path);
        const result = await repairRust(target, {
          rules: invocation.input.rules,
          addMissingDeps: invocation.input.addMissingDeps === true,
          binaryPath: configuredBinary()
        }, context.extensionPath);
        await scanTarget(target);
        return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(JSON.stringify(result, null, 2))]);
      }
    })
  );

  context.subscriptions.push(vscode.workspace.onDidSaveTextDocument((document) => {
    if (document.languageId === "rust" && vscode.workspace.getConfiguration("rustXray", document.uri).get<boolean>("autoScanOnSave", true)) {
      void scanTarget(document.uri.fsPath, document.uri, true);
    }
  }));
}

export function deactivate(): void {
  diagnostics.clear();
  contextRoot = undefined;
}
