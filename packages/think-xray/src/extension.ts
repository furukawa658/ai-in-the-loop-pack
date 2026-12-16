import path from "node:path";
import * as vscode from "vscode";
import type { XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { healThink } from "./heal.js";
import { scanThink, type ThinkScanResult } from "./scanner.js";
import { ThinkSqliteStore } from "./store.js";
import { anchorWorkspace, recordCheckpoint, recordEvent, registerHypothesis } from "./tools.js";
import type { CognitiveStatus } from "./types.js";

interface LineRangeHint {
  lineStart: number;
  lineEnd: number;
}

const scans = new Map<string, ThinkScanResult>();

function workspaceFolder(uri?: vscode.Uri): vscode.WorkspaceFolder | undefined {
  return uri ? vscode.workspace.getWorkspaceFolder(uri) : vscode.workspace.workspaceFolders?.[0];
}

function enabled(uri?: vscode.Uri): boolean {
  return vscode.workspace.getConfiguration("thinkXray", uri).get<boolean>("enabled", true);
}

function severity(value: XrayAnomaly["severity"]): vscode.DiagnosticSeverity {
  if (value === "error") return vscode.DiagnosticSeverity.Error;
  if (value === "warning") return vscode.DiagnosticSeverity.Warning;
  return vscode.DiagnosticSeverity.Information;
}

function anomalyPath(root: string, target: string): string {
  return path.isAbsolute(target) ? target : path.resolve(root, target);
}

function updateStatus(status: vscode.StatusBarItem, result?: ThinkScanResult): void {
  if (!result) {
    status.hide();
    return;
  }
  const icon: Record<CognitiveStatus, string> = {
    HEALTHY: "pulse",
    DRIFTING: "compass",
    LOOPING: "sync~spin",
    STUCK: "warning"
  };
  const count = result.anomalies.length;
  status.text = `$(${icon[result.cognitiveStatus]}) THINK: ${result.cognitiveStatus}${count ? ` (${count})` : ""}`;
  status.tooltip = `THINK-X-RAY: ${result.cognitiveStatus}; ${count} metacognitive diagnostic${count === 1 ? "" : "s"}`;
  status.backgroundColor = result.cognitiveStatus === "LOOPING" || result.cognitiveStatus === "STUCK"
    ? new vscode.ThemeColor("statusBarItem.errorBackground")
    : result.cognitiveStatus === "DRIFTING"
      ? new vscode.ThemeColor("statusBarItem.warningBackground")
      : undefined;
  status.show();
}

function diagnosticUris(root: string, result: ThinkScanResult): Set<string> {
  const uris = new Set<string>();
  for (const anomaly of result.anomalies) {
    const targets = anomaly.targetIds.length > 0 ? anomaly.targetIds : [result.snapshot.databasePath];
    for (const target of targets) uris.add(vscode.Uri.file(anomalyPath(root, target)).toString());
  }
  return uris;
}

function clearDiagnostics(root: string, result: ThinkScanResult | undefined, collection: vscode.DiagnosticCollection): void {
  if (!result) return;
  for (const uri of diagnosticUris(root, result)) collection.delete(vscode.Uri.parse(uri));
}

function updateDiagnostics(root: string, result: ThinkScanResult, collection: vscode.DiagnosticCollection): void {
  const grouped = new Map<string, vscode.Diagnostic[]>();
  for (const anomaly of result.anomalies) {
    const targets = anomaly.targetIds.length > 0 ? anomaly.targetIds : [result.snapshot.databasePath];
    for (const target of targets) {
      const targetPath = anomalyPath(root, target);
      const line = Math.max(0, (anomaly.location?.line ?? 1) - 1);
      const diagnostic = new vscode.Diagnostic(
        new vscode.Range(line, 0, line, Math.max(1, anomaly.location?.endColumn ?? 120)),
        `[${anomaly.code}] ${anomaly.message}\n${anomaly.remediationHint ?? ""}`,
        severity(anomaly.severity)
      );
      diagnostic.source = "THINK-X-RAY";
      diagnostic.code = anomaly.code;
      const key = vscode.Uri.file(targetPath).toString();
      grouped.set(key, [...(grouped.get(key) ?? []), diagnostic]);
    }
  }
  for (const [uri, diagnostics] of grouped) collection.set(vscode.Uri.parse(uri), diagnostics);
}

function languageModelResult(value: unknown): vscode.LanguageModelToolResult {
  return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(JSON.stringify(value, null, 2))]);
}

function relativeFile(root: string, filePath: string): string | undefined {
  const relative = path.relative(root, filePath).replaceAll("\\", "/");
  if (!relative || relative === ".." || relative.startsWith("../") || path.isAbsolute(relative)) return undefined;
  if (relative.startsWith(".xray/") || relative.startsWith(".git/")) return undefined;
  return relative;
}

export function activate(context: vscode.ExtensionContext): void {
  const collection = vscode.languages.createDiagnosticCollection("think-xray");
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 94);
  status.command = "thinkXray.scan";
  const readFiles = new Set<string>();
  const createdFiles = new Set<string>();
  const changedRanges = new Map<string, LineRangeHint>();
  let watcherTimer: NodeJS.Timeout | undefined;

  const refresh = async (root: string, silent = true): Promise<ThinkScanResult | undefined> => {
    const folder = vscode.workspace.workspaceFolders?.find((item) => item.uri.fsPath === root);
    const previous = scans.get(root);
    clearDiagnostics(root, previous, collection);
    if (!folder || !enabled(folder.uri)) {
      scans.delete(root);
      updateStatus(status);
      return undefined;
    }
    const result = scanThink(root);
    scans.set(root, result);
    updateDiagnostics(root, result, collection);
    updateStatus(status, result);
    if (!silent) {
      void vscode.window.showInformationMessage(`THINK-X-RAY: ${result.cognitiveStatus}, ${result.anomalies.length} diagnostic(s).`);
    }
    return result;
  };

  const refreshAll = async (silent = true): Promise<void> => {
    for (const folder of vscode.workspace.workspaceFolders ?? []) await refresh(folder.uri.fsPath, silent);
  };

  const markRead = (uri: vscode.Uri): void => {
    if (uri.scheme === "file") readFiles.add(uri.fsPath);
  };

  context.subscriptions.push(collection, status, {
    dispose: () => {
      if (watcherTimer) clearTimeout(watcherTimer);
      readFiles.clear();
      createdFiles.clear();
      changedRanges.clear();
    }
  });

  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((document) => markRead(document.uri)),
    vscode.window.onDidChangeActiveTextEditor((editor) => { if (editor) markRead(editor.document.uri); }),
    vscode.window.onDidChangeTextEditorSelection((event) => markRead(event.textEditor.document.uri)),
    vscode.workspace.onDidCreateFiles((event) => {
      for (const uri of event.files) createdFiles.add(uri.fsPath);
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document.uri.scheme !== "file" || event.contentChanges.length === 0) return;
      let lineStart = Number.MAX_SAFE_INTEGER;
      let lineEnd = 1;
      for (const change of event.contentChanges) {
        lineStart = Math.min(lineStart, change.range.start.line + 1);
        lineEnd = Math.max(lineEnd, change.range.end.line + 1 + change.text.split("\n").length - 1);
      }
      changedRanges.set(event.document.uri.fsPath, { lineStart, lineEnd: Math.max(lineStart, lineEnd) });
    }),
    vscode.workspace.onDidSaveTextDocument(async (document) => {
      if (document.uri.scheme !== "file" || !enabled(document.uri) || !vscode.workspace.getConfiguration("thinkXray", document.uri).get<boolean>("autoCapture", true)) return;
      const folder = workspaceFolder(document.uri);
      if (!folder) return;
      const relative = relativeFile(folder.uri.fsPath, document.uri.fsPath);
      if (!relative) return;
      const range = changedRanges.get(document.uri.fsPath) ?? { lineStart: 1, lineEnd: Math.min(document.lineCount, 20) };
      const startLine = Math.max(0, range.lineStart - 1);
      const endLine = Math.min(document.lineCount - 1, Math.max(startLine, range.lineEnd - 1));
      const snippet = document.getText(new vscode.Range(startLine, 0, endLine, document.lineAt(endLine).text.length));
      const store = new ThinkSqliteStore(folder.uri.fsPath);
      try {
        store.recordEdit({
          filePath: relative,
          lineStart: range.lineStart,
          lineEnd: range.lineEnd,
          contentSnippet: snippet,
          hadPriorRead: readFiles.has(document.uri.fsPath),
          isNewFile: createdFiles.has(document.uri.fsPath)
        });
      } finally {
        store.close();
      }
      readFiles.delete(document.uri.fsPath);
      createdFiles.delete(document.uri.fsPath);
      changedRanges.delete(document.uri.fsPath);
      await refresh(folder.uri.fsPath);
    })
  );

  if (typeof vscode.window.onDidEndTerminalShellExecution === "function") {
    context.subscriptions.push(vscode.window.onDidEndTerminalShellExecution(async (event) => {
      const commandLine = event.execution.commandLine.value.trim();
      if (!commandLine || /^(?:cd|ls|dir|pwd|clear|cls|echo)\b/i.test(commandLine)) return;
      const folder = workspaceFolder();
      if (!folder || !enabled(folder.uri) || !vscode.workspace.getConfiguration("thinkXray", folder.uri).get<boolean>("autoCapture", true)) return;
      let errorOutput = "";
      if ((event.exitCode ?? 0) !== 0) {
        try {
          const stream = event.execution.read();
          for await (const chunk of stream) {
            errorOutput += chunk;
            if (errorOutput.length >= 4000) break;
          }
        } catch {
          errorOutput = `Command exited with code ${event.exitCode ?? "unknown"}`;
        }
      }
      const store = new ThinkSqliteStore(folder.uri.fsPath);
      try {
        store.recordExecution({ command: commandLine, exitCode: event.exitCode ?? 0, errorOutput });
      } finally {
        store.close();
      }
      await refresh(folder.uri.fsPath);
    }));
  }

  const dbWatcher = vscode.workspace.createFileSystemWatcher("**/.xray/think-xray.sqlite*");
  const scheduleRefresh = (): void => {
    if (watcherTimer) clearTimeout(watcherTimer);
    watcherTimer = setTimeout(() => { void refreshAll(); }, 200);
  };
  dbWatcher.onDidChange(scheduleRefresh);
  dbWatcher.onDidCreate(scheduleRefresh);
  context.subscriptions.push(dbWatcher);

  const provider: vscode.McpServerDefinitionProvider<vscode.McpStdioServerDefinition> = {
    provideMcpServerDefinitions: () => {
      const root = workspaceFolder()?.uri.fsPath ?? "";
      return [new vscode.McpStdioServerDefinition(
        "THINK-X-RAY",
        process.execPath,
        [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
        { ELECTRON_RUN_AS_NODE: "1", THINK_XRAY_WORKSPACE_ROOT: root },
        String(context.extension.packageJSON.version)
      )];
    }
  };
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider("think-xray.local", provider));

  const root = (): string => workspaceFolder()?.uri.fsPath ?? "";
  context.subscriptions.push(
    vscode.lm.registerTool<Record<string, unknown>>("thinkx_anchor", { invoke: (invocation) => languageModelResult(anchorWorkspace(root(), invocation.input)) }),
    vscode.lm.registerTool<Record<string, unknown>>("thinkx_hypothesize", { invoke: (invocation) => languageModelResult(registerHypothesis(root(), invocation.input)) }),
    vscode.lm.registerTool<Record<string, unknown>>("thinkx_record_event", { invoke: async (invocation) => {
      const result = recordEvent(root(), invocation.input);
      await refresh(root());
      return languageModelResult(result);
    } }),
    vscode.lm.registerTool<Record<string, unknown>>("thinkx_scan", { invoke: async () => {
      const result = await refresh(root(), true);
      return languageModelResult(result ?? { error: "Open a trusted workspace before scanning." });
    } }),
    vscode.lm.registerTool<Record<string, unknown>>("thinkx_checkpoint", { invoke: (invocation) => languageModelResult(recordCheckpoint(root(), invocation.input)) })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("thinkXray.scan", async () => { await refreshAll(false); }),
    vscode.commands.registerCommand("thinkXray.checkpoint", async () => {
      const currentRoot = root();
      if (!currentRoot) return;
      const result = healThink(currentRoot);
      await refresh(currentRoot);
      void vscode.window.showInformationMessage(`THINK-X-RAY: ${result.actions.length ? result.actions.join(" ") : "No recovery action was needed."}`);
    }),
    vscode.commands.registerCommand("thinkXray.copyAiReport", async () => {
      const result = scans.get(root()) ?? (root() ? scanThink(root()) : undefined);
      if (!result) {
        void vscode.window.showInformationMessage("THINK-X-RAY: open a trusted workspace before copying a report.");
        return;
      }
      await vscode.env.clipboard.writeText(JSON.stringify(result, null, 2));
    }),
    vscode.commands.registerCommand("thinkXray.copyMcpConfig", async () => {
      const server = context.asAbsolutePath(path.join("dist", "mcp.cjs"));
      await vscode.env.clipboard.writeText(JSON.stringify({ servers: { "think-xray": { type: "stdio", command: process.execPath, args: [server] } } }, null, 2));
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("thinkXray")) void refreshAll();
    })
  );

  void refreshAll();
}

export function deactivate(): void {
  scans.clear();
}
