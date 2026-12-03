import * as vscode from "vscode";
import path from "node:path";
import { renderScanMarkdown, type ScanResult, type XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { scanWorkflow } from "./scanner.js";

const diagnostics = new Map<string, ScanResult>();
let collection: vscode.DiagnosticCollection;

function severity(value: XrayAnomaly["severity"]): vscode.DiagnosticSeverity {
  return value === "error"
    ? vscode.DiagnosticSeverity.Error
    : value === "warning"
      ? vscode.DiagnosticSeverity.Warning
      : vscode.DiagnosticSeverity.Information;
}

function workspaceRoot(uri?: vscode.Uri): string {
  const activeUri = uri ?? vscode.window.activeTextEditor?.document.uri;
  const folder = activeUri ? vscode.workspace.getWorkspaceFolder(activeUri) : undefined;
  return folder?.uri.fsPath
    ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
    ?? process.cwd();
}

function anomalyRange(anomaly: XrayAnomaly): vscode.Range {
  const startLine = Math.max(0, (anomaly.location?.line ?? 1) - 1);
  const startColumn = Math.max(0, (anomaly.location?.column ?? 1) - 1);
  const endLine = Math.max(startLine, (anomaly.location?.endLine ?? startLine + 1) - 1);
  const endColumn = Math.max(startColumn + 1, (anomaly.location?.endColumn ?? startColumn + 2) - 1);
  return new vscode.Range(startLine, startColumn, endLine, endColumn);
}

function updateDiagnostics(uri: vscode.Uri, result: ScanResult): void {
  collection.set(uri, result.anomalies.map((anomaly) => {
    const diagnostic = new vscode.Diagnostic(
      anomalyRange(anomaly),
      `[${anomaly.code}] ${anomaly.message}`,
      severity(anomaly.severity)
    );
    diagnostic.source = "PIPE-X-RAY";
    diagnostic.code = anomaly.code;
    return diagnostic;
  }));
  diagnostics.set(uri.fsPath, result);
}

function renderAiReport(result: ScanResult): string {
  return `${JSON.stringify({
    instructions: [
      "Preserve the existing workflow behavior.",
      "Apply only the smallest change needed for each finding.",
      "Follow least privilege and never broaden access.",
      "Do not execute the workflow or contact GitHub."
    ],
    context: {
      targetPath: result.targetPath,
      targetHash: result.targetHash,
      scanId: result.scanId
    },
    findings: result.anomalies.map((anomaly) => ({
      ruleId: anomaly.code,
      severity: anomaly.severity,
      message: anomaly.message,
      targetIds: anomaly.targetIds,
      location: anomaly.location,
      evidence: anomaly.evidence,
      remediationHint: anomaly.remediationHint,
      remediation: anomaly.remediation
    }))
  }, null, 2)}\n`;
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function renderGraph(result: ScanResult): string {
  const jobs = result.units.map((unit, index) => {
    const shape = unit.shapes[0];
    let needs: string[] = [];
    try { needs = JSON.parse(String(shape?.metrics?.needs ?? "[]")) as string[]; } catch { needs = []; }
    return { id: shape?.id.replace(/^job-/, "") ?? unit.name, name: unit.name, index, needs };
  });
  const width = 920;
  const rowHeight = 104;
  const height = Math.max(240, jobs.length * rowHeight + 80);
  const edges = jobs.flatMap((job) => job.needs.flatMap((need) => {
    const source = jobs.find((candidate) => candidate.id === need);
    return source ? [{ source, target: job }] : [];
  }));
  const edgeMarkup = edges.map(({ source, target }) => `<path d="M 300 ${source.index * rowHeight + 58} C 380 ${source.index * rowHeight + 58}, 470 ${target.index * rowHeight + 58}, 560 ${target.index * rowHeight + 58}" class="edge" marker-end="url(#arrow)" />`).join("");
  const nodeMarkup = jobs.map((job) => `<g class="node" transform="translate(48 ${job.index * rowHeight + 24})"><rect width="252" height="68" rx="4"/><text x="16" y="29">${escapeHtml(job.name)}</text><text class="id" x="16" y="51">${escapeHtml(job.id)}</text></g><g class="node" transform="translate(560 ${job.index * rowHeight + 24})"><rect width="312" height="68" rx="4"/><text x="16" y="29">${escapeHtml(job.name)}</text><text class="id" x="16" y="51">needs: ${escapeHtml(job.needs.join(", ") || "none")}</text></g>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:#f7f8fa;color:#18202a;font-family:system-ui,sans-serif}h1{font-size:20px;margin:20px 28px}.canvas{overflow:auto;padding:0 12px 24px}.edge{fill:none;stroke:#4b6675;stroke-width:2}.node rect{fill:#fff;stroke:#8aa0ad;stroke-width:1.5}.node text{font-size:14px;fill:#18202a}.node .id{font-size:12px;fill:#52636d}</style></head><body><h1>PIPE-X-RAY Workflow Graph</h1><div class="canvas"><svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Workflow dependency graph"><defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto"><path d="M0,0 L0,6 L8,3 z" fill="#4b6675"/></marker></defs>${edgeMarkup}${nodeMarkup}</svg></div></body></html>`;
}

async function selectWorkflow(): Promise<vscode.Uri | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
  if (active && [".yml", ".yaml"].includes(path.extname(active.fsPath).toLowerCase())) {
    return active;
  }
  return (await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    filters: { Workflow: ["yml", "yaml"] },
    title: "Select a GitHub Actions workflow for PIPE-X-RAY"
  }))?.[0];
}

async function scanUri(uri: vscode.Uri, silent = false): Promise<ScanResult | undefined> {
  try {
    const maxBytes = vscode.workspace.getConfiguration("pipeXray", uri).get<number>("maxBytes", 2 * 1024 * 1024);
    const result = await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification,
      title: `PIPE-X-RAY: ${path.basename(uri.fsPath)}`,
      cancellable: false
    }, () => scanWorkflow(uri.fsPath, { workspaceRoot: workspaceRoot(uri), maxBytes }));
    updateDiagnostics(uri, result);
    if (!silent) {
      void vscode.window.showInformationMessage(`PIPE-X-RAY scan complete: ${result.summary.errorCount} error(s), ${result.summary.warningCount} warning(s)`);
    }
    return result;
  } catch (error: unknown) {
    void vscode.window.showErrorMessage(`PIPE-X-RAY could not scan ${uri.fsPath}: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

async function latestResult(): Promise<ScanResult | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
  if (active) {
    const cached = diagnostics.get(active.fsPath);
    if (cached) return cached;
  }
  const selected = await selectWorkflow();
  return selected ? scanUri(selected) : undefined;
}

function quickFixes(document: vscode.TextDocument, context: vscode.CodeActionContext): vscode.CodeAction[] {
  const result = diagnostics.get(document.uri.fsPath);
  if (!result) return [];
  const actions: vscode.CodeAction[] = [];
  for (const diagnostic of context.diagnostics) {
    const anomaly = result.anomalies.find((candidate) => candidate.code === diagnostic.code && candidate.message === diagnostic.message.replace(/^\[[^\]]+\]\s*/, ""));
    if (!anomaly) continue;
    if (anomaly.code === "TIMEOUT_MISSING") {
      const jobName = String(anomaly.evidence.job ?? "");
      const jobLine = Array.from({ length: document.lineCount }, (_, index) => index).find((index) => document.lineAt(index).text.match(new RegExp(`^\\s*${jobName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:\\s*$`)));
      const indentation = jobLine === undefined ? "    " : document.lineAt(jobLine).text.match(/^\s*/)?.[0] ?? "";
      const stepsLine = jobLine === undefined ? diagnostic.range.start.line : Array.from({ length: document.lineCount - jobLine }, (_, offset) => jobLine + offset).find((index) => document.lineAt(index).text === `${indentation}  steps:`);
      if (stepsLine !== undefined) {
        const action = new vscode.CodeAction("Add a 15-minute job timeout", vscode.CodeActionKind.QuickFix);
        action.edit = new vscode.WorkspaceEdit();
        action.edit.insert(document.uri, new vscode.Position(stepsLine, 0), `${indentation}  timeout-minutes: 15\n`);
        action.diagnostics = [diagnostic];
        actions.push(action);
      }
    }
    if (anomaly.code === "OVERBROAD_PERMISSIONS") {
      const line = document.lineAt(diagnostic.range.start.line);
      if (line.text.includes("write-all")) {
        const indentation = line.text.match(/^\s*/)?.[0] ?? "";
        const comment = line.text.match(/\s+(#.*)$/)?.[1];
        const action = new vscode.CodeAction("Restrict permissions to contents: read", vscode.CodeActionKind.QuickFix);
        action.edit = new vscode.WorkspaceEdit();
        action.edit.replace(document.uri, line.range, `${indentation}permissions:${comment ? ` ${comment}` : ""}\n${indentation}  contents: read`);
        action.diagnostics = [diagnostic];
        actions.push(action);
      }
    }
    if (anomaly.code === "PIPEX-OPS-001" && typeof anomaly.evidence.runner === "string") {
      const current = anomaly.evidence.runner;
      const replacement = current.startsWith("ubuntu-") ? "ubuntu-latest" : current.startsWith("macos-") ? "macos-latest" : current.startsWith("windows-") ? "windows-latest" : "";
      if (replacement) {
        const line = document.lineAt(diagnostic.range.start.line);
        const offset = line.text.indexOf(current);
        if (offset >= 0) {
          const action = new vscode.CodeAction(`Upgrade runner to ${replacement}`, vscode.CodeActionKind.QuickFix);
          action.edit = new vscode.WorkspaceEdit();
          action.edit.replace(document.uri, new vscode.Range(diagnostic.range.start.line, offset, diagnostic.range.start.line, offset + current.length), replacement);
          action.diagnostics = [diagnostic];
          actions.push(action);
        }
      }
    }
  }
  return actions;
}

async function scanWorkspace(): Promise<void> {
  const root = vscode.workspace.workspaceFolders?.[0];
  if (!root) {
    void vscode.window.showWarningMessage("Open a workspace before scanning GitHub Actions workflows.");
    return;
  }
  const files = await vscode.workspace.findFiles(".github/workflows/*.{yml,yaml}", "**/{node_modules,dist,.git}/**", 100);
  for (const file of files) await scanUri(file, true);
  void vscode.window.showInformationMessage(`PIPE-X-RAY scanned ${files.length} workflow file(s).`);
}

export function activate(context: vscode.ExtensionContext): void {
  collection = vscode.languages.createDiagnosticCollection("pipe-xray");
  context.subscriptions.push(collection);
  context.subscriptions.push(vscode.commands.registerCommand("pipeXray.scanActive", async () => {
    const selected = await selectWorkflow();
    if (selected) await scanUri(selected);
  }));
  context.subscriptions.push(vscode.commands.registerCommand("pipeXray.scanWorkspace", scanWorkspace));
  context.subscriptions.push(vscode.commands.registerCommand("pipeXray.copyAiReport", async () => {
    const result = await latestResult();
    if (result) {
      await vscode.env.clipboard.writeText(renderAiReport(result));
      void vscode.window.showInformationMessage("PIPE-X-RAY copied the AI report with remediation context.");
    }
  }));
  context.subscriptions.push(vscode.commands.registerCommand("pipeXray.showWorkflowGraph", async () => {
    const result = await latestResult();
    if (!result) return;
    const panel = vscode.window.createWebviewPanel("pipeXray.workflowGraph", "PIPE-X-RAY Workflow Graph", vscode.ViewColumn.Beside, { enableScripts: false });
    panel.webview.html = renderGraph(result);
  }));
  context.subscriptions.push(vscode.commands.registerCommand("pipeXray.copyMcpConfig", async () => {
    const config = {
      servers: {
        "pipe-xray": {
          type: "stdio",
          command: process.execPath,
          args: [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
          env: {
            ELECTRON_RUN_AS_NODE: "1",
            PIPEX_WORKSPACE_ROOT: workspaceRoot()
          }
        }
      }
    };
    await vscode.env.clipboard.writeText(`${JSON.stringify(config, null, 2)}\n`);
    void vscode.window.showInformationMessage("PIPE-X-RAY copied the MCP server configuration.");
  }));
  context.subscriptions.push(vscode.commands.registerCommand("pipeXray.saveAiReport", async () => {
    const result = await latestResult();
    if (!result) return;
    const target = await vscode.window.showSaveDialog({
      filters: { JSON: ["json"], Markdown: ["md"] },
      saveLabel: "Save PIPE-X-RAY Report"
    });
    if (!target) return;
    const content = target.fsPath.toLowerCase().endsWith(".md")
      ? renderScanMarkdown(result)
      : renderAiReport(result);
    await vscode.workspace.fs.writeFile(target, Buffer.from(content, "utf8"));
    void vscode.window.showTextDocument(target);
  }));

  const provider: vscode.McpServerDefinitionProvider<vscode.McpStdioServerDefinition> = {
    provideMcpServerDefinitions: () => [new vscode.McpStdioServerDefinition(
      "PIPE-X-RAY",
      process.execPath,
      [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
      {
        ELECTRON_RUN_AS_NODE: "1",
        PIPEX_WORKSPACE_ROOT: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? ""
      },
      String(context.extension.packageJSON.version)
    )]
  };
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider("pipe-xray.local", provider));
  context.subscriptions.push(vscode.languages.registerCodeActionsProvider(
    [{ language: "yaml", scheme: "file" }, { language: "github-actions-workflow", scheme: "file" }],
    { provideCodeActions: (document, _range, codeActionContext) => quickFixes(document, codeActionContext) },
    { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
  ));

  const watcher = vscode.workspace.createFileSystemWatcher("**/.github/workflows/*.{yml,yaml}");
  context.subscriptions.push(watcher);
  context.subscriptions.push(watcher.onDidChange((uri) => {
    if (vscode.workspace.getConfiguration("pipeXray", uri).get<boolean>("autoScanOnSave", true)) {
      void scanUri(uri, true);
    }
  }));
}

export function deactivate(): void {
  diagnostics.clear();
}
