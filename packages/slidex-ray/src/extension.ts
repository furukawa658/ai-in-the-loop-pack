import * as vscode from "vscode";
import path from "node:path";
import { renderScanMarkdown, type ScanResult, type XrayAnomaly } from "@ai-in-the-loop/xray-core";
import type { SafeMargin } from "./config.js";
import { brandReportPath, runInitCommand, type BrandReport } from "./init.js";
import { createRepairPreview, findDiagnosticAnomalies, isPreviewable, renderPreviewHtml, type RepairReport } from "./preview.js";
import { parseQualityProfile, scanPptx, type SlidexScanResult } from "./scanner.js";

const diagnostics = new Map<string, SlidexScanResult>();
let diagnosticCollection: vscode.DiagnosticCollection;
let nativeWasmPath: string;

function anomalySeverity(severity: XrayAnomaly["severity"]): vscode.DiagnosticSeverity {
  if (severity === "error") {
    return vscode.DiagnosticSeverity.Error;
  }
  if (severity === "warning") {
    return vscode.DiagnosticSeverity.Warning;
  }
  return vscode.DiagnosticSeverity.Information;
}

function updateDiagnostics(uri: vscode.Uri, result: SlidexScanResult): void {
  const items = result.anomalies.map((anomaly) => {
    const diagnostic = new vscode.Diagnostic(
      new vscode.Range(0, 0, 0, 1),
      `[${anomaly.code}] ${anomaly.message}`,
      anomalySeverity(anomaly.severity)
    );
    diagnostic.source = "SLIDEX-RAY";
    diagnostic.code = anomaly.code;
    return diagnostic;
  });
  diagnosticCollection.set(uri, items);
  diagnostics.set(uri.fsPath, result);
}

function explicitSafeMargin(uri: vscode.Uri): SafeMargin | undefined {
  const inspected = vscode.workspace.getConfiguration("slidexRay", uri).inspect<SafeMargin>("safeMargin");
  return inspected?.workspaceFolderValue
    ?? inspected?.workspaceValue
    ?? inspected?.globalValue
    ?? undefined;
}

async function selectActivePptx(): Promise<vscode.Uri | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
  if (active?.fsPath.toLowerCase().endsWith(".pptx")) {
    return active;
  }
  const selected = await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    filters: { PowerPoint: ["pptx"] },
    title: "Select a PPTX file for SLIDEX-RAY"
  });
  return selected?.[0];
}

function explicitProfile(uri: vscode.Uri): string | undefined {
  const inspected = vscode.workspace.getConfiguration("slidexRay", uri).inspect<string>("profile");
  return inspected?.workspaceFolderValue
    ?? inspected?.workspaceValue
    ?? inspected?.globalValue
    ?? undefined;
}

async function scanUri(uri: vscode.Uri, silent = false): Promise<SlidexScanResult | undefined> {
  try {
    const configuredProfile = explicitProfile(uri);
    const configuredMargin = explicitSafeMargin(uri);
    const result = await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification,
      title: `SLIDEX-RAY: ${path.basename(uri.fsPath)}`,
      cancellable: false
    }, () => scanPptx(uri.fsPath, {
      ...(configuredMargin ? { safeMargin: configuredMargin } : {}),
      includeHidden: true,
      ...(configuredProfile ? { profile: parseQualityProfile(configuredProfile) } : {}),
      nativeWasmPath
    }));
    updateDiagnostics(uri, result);
    if (!silent) {
      await vscode.commands.executeCommand("workbench.actions.view.problems");
      const label = `${result.summary.errorCount} error(s), ${result.summary.warningCount} warning(s)`;
      void vscode.window.showInformationMessage(`SLIDEX-RAY scan complete: ${label}`);
    }
    return result;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    void vscode.window.showErrorMessage(`SLIDEX-RAY could not scan ${uri.fsPath}: ${message}`);
    return undefined;
  }
}

async function latestResult(): Promise<ScanResult | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
  if (active) {
    const cached = diagnostics.get(active.fsPath);
    if (cached) {
      return cached;
    }
  }
  const selected = await selectActivePptx();
  return selected ? scanUri(selected) : undefined;
}

async function previewRepair(uri: vscode.Uri, requestedAnomalyId?: string): Promise<RepairReport | undefined> {
  const scan = diagnostics.get(uri.fsPath) ?? await scanUri(uri, true);
  if (!scan) {
    return undefined;
  }
  let anomalyId = requestedAnomalyId;
  if (!anomalyId) {
    const candidates = scan.anomalies.filter((anomaly) => isPreviewable(scan, anomaly.id));
    if (candidates.length === 0) {
      void vscode.window.showInformationMessage("SLIDEX-RAY found no Problems that support a deterministic repair.");
      return undefined;
    }
    const selected = await vscode.window.showQuickPick(candidates.map((anomaly) => ({
      label: `[${anomaly.code}] ${anomaly.message}`,
      description: `Slide ${anomaly.unitIndex}`,
      anomalyId: anomaly.id
    })), { placeHolder: "Select a finding to compare before and after repair" });
    anomalyId = selected?.anomalyId;
  }
  if (!anomalyId) {
    return undefined;
  }

  try {
    const preview = await createRepairPreview(scan, anomalyId);
    const panel = vscode.window.createWebviewPanel(
      "slidexRay.repairPreview",
      `SLIDEX-RAY: Slide ${preview.report.slide} repair`,
      vscode.ViewColumn.Active,
      { enableScripts: false, localResourceRoots: [] }
    );
    panel.webview.html = renderPreviewHtml(preview);
    const output = preview.report.output;
    const message = `SLIDEX-RAY repair check ${preview.report.verdict}. The original PPTX was not modified.`;
    const show = preview.report.verdict === "passed"
      ? vscode.window.showInformationMessage
      : vscode.window.showWarningMessage;
    void show(message, ...(output ? ["Reveal Repaired Copy"] : [])).then((choice) => {
      if (choice && output) {
        void vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(output.path));
      }
    });
    return preview.report;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    void vscode.window.showErrorMessage(`SLIDEX-RAY could not preview the repair: ${message}`);
    return undefined;
  }
}

function brandReportMarkdown(report: BrandReport): string {
  const cell = (value: string) => value.replace(/[\r\n]+/g, " ").replace(/[\\|`*_[\]<>]/g, "\\$&");
  const rows = report.candidates.map((entry) => {
    const value = typeof entry.value === "object" ? JSON.stringify(entry.value) : String(entry.value);
    const evidence = entry.evidence.slice(0, 5)
      .map((item) => [item.slide ? `slide ${item.slide}` : item.part, item.shapeId ?? ""].join(" ").trim())
      .join("; ");
    const more = entry.evidenceCount > 5 ? ` (+${entry.evidenceCount - 5})` : "";
    const status = entry.status === "confirmed" ? "confirmed" : "NEEDS HUMAN REVIEW";
    return `| ${cell(entry.field)} | ${cell(value)} | ${status} | ${cell(entry.reason)} | ${cell(evidence)}${more} |`;
  });
  return [
    "# SLIDEX-RAY brand extraction",
    "",
    `Source: ${cell(report.sourcePath)}`,
    "",
    "Only confirmed values were written to the config. Review the others and add them by hand.",
    "",
    "| Field | Value | Status | Reason | Evidence |",
    "|---|---|---|---|---|",
    ...rows,
    ""
  ].join("\n");
}
async function initBrandConfig(resourceUri?: vscode.Uri): Promise<void> {
  let targetFolder = resourceUri;
  if (targetFolder) {
    const stat = await vscode.workspace.fs.stat(targetFolder);
    if (stat.type !== vscode.FileType.Directory) {
      targetFolder = vscode.Uri.file(path.dirname(targetFolder.fsPath));
    }
  }
  if (!targetFolder) {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders?.length) {
      void vscode.window.showWarningMessage("Open a workspace before initializing slidex.config.json.");
      return;
    }
    targetFolder = folders.length === 1
      ? folders[0]!.uri
      : await vscode.window.showWorkspaceFolderPick({ placeHolder: "Select the target workspace folder" }).then((folder) => folder?.uri);
  }
  if (!targetFolder) {
    return;
  }

  const selected = await vscode.window.showQuickPick([
    { label: "Japanese Business (jp-biz)", detail: "Yu Gothic UI / Meiryo UI, 12pt body, Japanese draft markers", value: "jp-biz" },
    { label: "Standard Presentation (default)", detail: "General business and mixed-language decks", value: "default" },
    { label: "Minimal Delivery Guard (minimal)", detail: "Placeholder and hidden-slide checks only", value: "minimal" },
    { label: "Extract from Approved Master Deck (.pptx)", detail: "Detect font families, colors, and minimum font sizes", value: "from-pptx" }
  ], {
    title: "SLIDEX-RAY: Initialize Brand Configuration",
    placeHolder: "Choose a preset or extract rules from an approved PPTX"
  });
  if (!selected) {
    return;
  }

  const outputPath = path.join(targetFolder.fsPath, "slidex.config.json");
  const exists = async (filePath: string) => {
    try {
      await vscode.workspace.fs.stat(vscode.Uri.file(filePath));
      return true;
    } catch (error: unknown) {
      if ((error as { code?: string }).code === "FileNotFound") {
        return false;
      }
      throw error;
    }
  };
  let force = false;
  const existing = [outputPath, ...(selected.value === "from-pptx" ? [brandReportPath(outputPath)] : [])];
  for (const filePath of existing) {
    if (await exists(filePath)) {
      const overwrite = await vscode.window.showWarningMessage(
        `${path.basename(filePath)} already exists in ${targetFolder.fsPath}. Overwrite the generated files?`,
        { modal: true },
        "Overwrite"
      );
      if (overwrite !== "Overwrite") {
        return;
      }
      force = true;
      break;
    }
  }

  let fromPptx: string | undefined;
  if (selected.value === "from-pptx") {
    const files = await vscode.window.showOpenDialog({
      title: "Select Approved Master PowerPoint Deck",
      defaultUri: targetFolder,
      filters: { PowerPoint: ["pptx"] },
      canSelectMany: false
    });
    fromPptx = files?.[0]?.fsPath;
    if (!fromPptx) {
      return;
    }
  }
  const result = await vscode.window.withProgress({
    location: vscode.ProgressLocation.Notification,
    title: "SLIDEX-RAY: Generating slidex.config.json",
    cancellable: false
  }, async () => runInitCommand({
    ...(selected.value !== "from-pptx"
      ? { preset: selected.value as "default" | "jp-biz" | "minimal" }
      : { fromPptx }),
    outPath: outputPath,
    force
  }));
  const document = await vscode.workspace.openTextDocument(vscode.Uri.file(result.writtenPath));
  await vscode.window.showTextDocument(document, { preview: false });
  if (!result.report) {
    void vscode.window.showInformationMessage(`SLIDEX-RAY created slidex.config.json (${result.source}).`);
    return;
  }
  const summary = await vscode.workspace.openTextDocument({ language: "markdown", content: brandReportMarkdown(result.report) });
  await vscode.window.showTextDocument(summary, { preview: false, viewColumn: vscode.ViewColumn.Beside });
  const reviewCount = result.report.candidates.filter((entry) => entry.status === "needs-review").length;
  void vscode.window.showInformationMessage(
    `SLIDEX-RAY created slidex.config.json. ${reviewCount} candidate(s) need human review; evidence is in ${path.basename(result.reportPath!)}.`
  );
}

async function scanWorkspace(): Promise<void> {
  if (!vscode.workspace.workspaceFolders?.length) {
    void vscode.window.showWarningMessage("Open a workspace before scanning PPTX files.");
    return;
  }
  const files = await vscode.workspace.findFiles("**/*.pptx", "**/{node_modules,dist,.git,.slidex}/**", 100);
  if (files.length === 0) {
    void vscode.window.showInformationMessage("SLIDEX-RAY found no PPTX files in the workspace.");
    return;
  }
  for (const file of files) {
    await scanUri(file, true);
  }
  void vscode.window.showInformationMessage(`SLIDEX-RAY scanned ${files.length} PPTX file(s).`);
}

export function activate(context: vscode.ExtensionContext): void {
  nativeWasmPath = context.asAbsolutePath(path.join("dist", "native", "slidex-ray-native.wasm"));
  process.env.SLIDEXRAY_WASM_PATH = nativeWasmPath;
  diagnosticCollection = vscode.languages.createDiagnosticCollection("slidex-ray");
  context.subscriptions.push(diagnosticCollection);

  context.subscriptions.push(vscode.commands.registerCommand("slidexRay.scanActive", async (resource?: vscode.Uri) => {
    const selected = resource?.fsPath.toLowerCase().endsWith(".pptx")
      ? resource
      : await selectActivePptx();
    if (selected) {
      await scanUri(selected);
    }
  }));
  context.subscriptions.push(vscode.commands.registerCommand("slidexRay.scanWorkspace", scanWorkspace));
  context.subscriptions.push(vscode.commands.registerCommand("slidex-ray.initConfig", initBrandConfig));
  context.subscriptions.push(vscode.commands.registerCommand("slidexRay.previewRepair", async (
    uriValue?: vscode.Uri,
    anomalyId?: string
  ) => {
    const uri = uriValue ?? await selectActivePptx();
    return uri ? previewRepair(uri, anomalyId) : undefined;
  }));
  context.subscriptions.push(vscode.commands.registerCommand("slidexRay.copyAiReport", async () => {
    const result = await latestResult();
    if (result) {
      await vscode.env.clipboard.writeText(JSON.stringify(result, null, 2));
      void vscode.window.showInformationMessage("SLIDEX-RAY copied the AI report.");
    }
  }));
  context.subscriptions.push(vscode.commands.registerCommand("slidexRay.saveAiReport", async () => {
    const result = await latestResult();
    if (!result) {
      return;
    }
    const target = await vscode.window.showSaveDialog({
      filters: { JSON: ["json"], Markdown: ["md"] },
      saveLabel: "Save SLIDEX-RAY Report"
    });
    if (!target) {
      return;
    }
    const content = target.fsPath.toLowerCase().endsWith(".md")
      ? renderScanMarkdown(result)
      : JSON.stringify(result, null, 2);
    await vscode.workspace.fs.writeFile(target, Buffer.from(content, "utf8"));
    void vscode.window.showTextDocument(target);
  }));

  const codeActions = vscode.languages.registerCodeActionsProvider(
    { pattern: "**/*.pptx" },
    {
      provideCodeActions: (_document, _range, codeActionContext) => {
        const actions: vscode.CodeAction[] = [];
        const scan = diagnostics.get(_document.uri.fsPath);
        for (const diagnostic of codeActionContext.diagnostics) {
          for (const anomaly of scan ? findDiagnosticAnomalies(scan, diagnostic) : []) {
            const title = `Compare repair before and after (Slide ${anomaly.unitIndex})`;
            const action = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
            action.diagnostics = [diagnostic];
            action.command = {
              title,
              command: "slidexRay.previewRepair",
              arguments: [_document.uri, anomaly.id]
            };
            actions.push(action);
          }
        }
        return actions;
      }
    },
    { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
  );
  context.subscriptions.push(codeActions);

  const provider: vscode.McpServerDefinitionProvider<vscode.McpStdioServerDefinition> = {
    provideMcpServerDefinitions: () => [
      new vscode.McpStdioServerDefinition(
        "SLIDEX-RAY",
        process.execPath,
        [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
        {
          ELECTRON_RUN_AS_NODE: "1",
          SLIDEX_WORKSPACE_ROOT: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "",
          SLIDEXRAY_WASM_PATH: nativeWasmPath
        },
        String(context.extension.packageJSON.version)
      )
    ]
  };
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider("slidex-ray.local", provider));

  const watcher = vscode.workspace.createFileSystemWatcher("**/*.pptx");
  context.subscriptions.push(watcher);
  context.subscriptions.push(watcher.onDidChange((uri) => {
    const autoScan = vscode.workspace.getConfiguration("slidexRay", uri).get<boolean>("autoScanOnSave", true);
    if (autoScan && !uri.fsPath.split(path.sep).includes(".slidex")) {
      void scanUri(uri, true);
    }
  }));
}

export function deactivate(): void {
  diagnostics.clear();
}
