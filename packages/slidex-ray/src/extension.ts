import * as vscode from "vscode";
import path from "node:path";
import { renderScanMarkdown, type ScanResult, type XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { runSafeMarginRepair, type RepairWorkflowResult } from "./extension-repair.js";
import { runInitCommand } from "./init.js";
import { applySlidePatchSet, defaultSlideSnapshotPath } from "./patch.js";
import { parseQualityProfile, scanPptx } from "./scanner.js";

const diagnostics = new Map<string, ScanResult>();
const diagnosticMetadata = new WeakMap<vscode.Diagnostic, SlidexDiagnosticData>();
let diagnosticCollection: vscode.DiagnosticCollection;
let nativeWasmPath: string;

interface SlidexDiagnosticData {
  anomalyId: string;
  scanId: string;
}

function anomalySeverity(severity: XrayAnomaly["severity"]): vscode.DiagnosticSeverity {
  if (severity === "error") {
    return vscode.DiagnosticSeverity.Error;
  }
  if (severity === "warning") {
    return vscode.DiagnosticSeverity.Warning;
  }
  return vscode.DiagnosticSeverity.Information;
}

function updateDiagnostics(uri: vscode.Uri, result: ScanResult): void {
  const items = result.anomalies.map((anomaly) => {
    const diagnostic = new vscode.Diagnostic(
      new vscode.Range(0, 0, 0, 1),
      `[${anomaly.code}] ${anomaly.message}`,
      anomalySeverity(anomaly.severity)
    );
    diagnostic.source = "SLIDEX-RAY";
    diagnostic.code = anomaly.code;
    diagnosticMetadata.set(diagnostic, { anomalyId: anomaly.id, scanId: result.scanId });
    return diagnostic;
  });
  diagnosticCollection.set(uri, items);
  diagnostics.set(uri.fsPath, result);
}

function safeMargin(): { left: number; right: number; top: number; bottom: number } {
  const configured = vscode.workspace.getConfiguration("slidexRay").get<{ left: number; right: number; top: number; bottom: number }>("safeMargin");
  return configured ?? { left: 0.05, right: 0.05, top: 0.06, bottom: 0.07 };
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

async function scanUri(uri: vscode.Uri, silent = false): Promise<ScanResult | undefined> {
  try {
    const configuredProfile = explicitProfile(uri);
    const result = await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification,
      title: `SLIDEX-RAY: ${path.basename(uri.fsPath)}`,
      cancellable: false
    }, () => scanPptx(uri.fsPath, {
      safeMargin: safeMargin(),
      includeHidden: true,
      ...(configuredProfile ? { profile: parseQualityProfile(configuredProfile) } : {}),
      nativeWasmPath
    }));
    updateDiagnostics(uri, result);
    if (!silent) {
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

function showRepairNotification(result: RepairWorkflowResult): void {
  if (result.notification === "info") {
    void vscode.window.showInformationMessage(result.message);
  } else if (result.notification === "warning") {
    void vscode.window.showWarningMessage(result.message);
  } else if (result.notification === "error") {
    void vscode.window.showErrorMessage(result.message);
  }
}

async function previewSafeMarginRepair(uri: vscode.Uri, requestedAnomalyId?: string): Promise<void> {
  const scan = diagnostics.get(uri.fsPath) ?? await scanUri(uri, true);
  if (!scan) {
    return;
  }
  const candidates = scan.anomalies.filter((anomaly) => anomaly.code === "SAFE_MARGIN_VIOLATION");
  if (candidates.length === 0) {
    void vscode.window.showInformationMessage("SLIDEX-RAY found no safe-margin diagnostics that support a Quick Fix.");
    return;
  }

  let anomalyId = requestedAnomalyId;
  if (!anomalyId) {
    if (candidates.length === 1) {
      anomalyId = candidates[0]?.id;
    } else {
      const selected = await vscode.window.showQuickPick(candidates.map((anomaly) => ({
        label: anomaly.message,
        description: `Slide ${anomaly.unitIndex}`,
        anomalyId: anomaly.id
      })), { placeHolder: "Select a safe-margin finding to preview" });
      anomalyId = selected?.anomalyId;
    }
  }
  if (!anomalyId) {
    return;
  }

  const result = await runSafeMarginRepair(scan, anomalyId, safeMargin(), {
    confirm: async (preview) => (await vscode.window.showInformationMessage(
      preview,
      { modal: true },
      "Apply Patch"
    )) === "Apply Patch",
    apply: async (patchSet) => applySlidePatchSet(scan, patchSet, {
      includeHidden: true,
      safeMargin: safeMargin(),
      snapshotPath: defaultSlideSnapshotPath(scan.targetPath, scan.targetHash)
    })
  });
  if (result.applyResult?.verificationScan) {
    updateDiagnostics(uri, result.applyResult.verificationScan);
  }
  showRepairNotification(result);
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
  let force = false;
  try {
    await vscode.workspace.fs.stat(vscode.Uri.file(outputPath));
    const overwrite = await vscode.window.showWarningMessage(
      `slidex.config.json already exists in ${targetFolder.fsPath}. Overwrite it?`,
      { modal: true },
      "Overwrite"
    );
    if (overwrite !== "Overwrite") {
      return;
    }
    force = true;
  } catch (error: unknown) {
    if (!((error as { code?: string }).code === "FileNotFound" || (error as { name?: string }).name === "FileNotFound")) {
      throw error;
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
  void vscode.window.showInformationMessage(`SLIDEX-RAY created slidex.config.json (${result.source}).`);
}

async function scanWorkspace(): Promise<void> {
  if (!vscode.workspace.workspaceFolders?.length) {
    void vscode.window.showWarningMessage("Open a workspace before scanning PPTX files.");
    return;
  }
  const files = await vscode.workspace.findFiles("**/*.pptx", "**/{node_modules,dist,.git}/**", 100);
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

  context.subscriptions.push(vscode.commands.registerCommand("slidexRay.scanActive", async () => {
    const selected = await selectActivePptx();
    if (selected) {
      await scanUri(selected);
    }
  }));
  context.subscriptions.push(vscode.commands.registerCommand("slidexRay.scanWorkspace", scanWorkspace));
  context.subscriptions.push(vscode.commands.registerCommand("slidex-ray.initConfig", initBrandConfig));
  context.subscriptions.push(vscode.commands.registerCommand("slidexRay.previewSafeMarginRepair", async (
    uriValue?: vscode.Uri,
    anomalyId?: string
  ) => {
    const uri = uriValue ?? await selectActivePptx();
    if (uri) {
      await previewSafeMarginRepair(uri, anomalyId);
    }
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
    { scheme: "file", pattern: "**/*.pptx" },
    {
      provideCodeActions: (_document, _range, codeActionContext) => {
        const actions: vscode.CodeAction[] = [];
        for (const diagnostic of codeActionContext.diagnostics) {
          const data = diagnosticMetadata.get(diagnostic);
          if (diagnostic.source !== "SLIDEX-RAY"
            || diagnostic.code !== "SAFE_MARGIN_VIOLATION"
            || !data?.anomalyId) {
            continue;
          }
          const action = new vscode.CodeAction(
            "Preview safe-margin correction",
            vscode.CodeActionKind.QuickFix
          );
          action.diagnostics = [diagnostic];
          action.isPreferred = true;
          action.command = {
            title: "Preview safe-margin correction",
            command: "slidexRay.previewSafeMarginRepair",
            arguments: [_document.uri, data.anomalyId]
          };
          actions.push(action);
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
    if (autoScan) {
      void scanUri(uri, true);
    }
  }));
}

export function deactivate(): void {
  diagnostics.clear();
}
