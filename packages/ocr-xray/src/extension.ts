import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import * as vscode from "vscode";
import { renderScanMarkdown, type ScanResult, type XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { exportVisualTargets, healVisualTarget, readVisualMarkdown } from "./actions.js";
import { saveClipboardImage } from "./clipboard.js";
import { OcrXrayRunner } from "./runner.js";
import { scanVisualTarget, type OcrScanSnapshot } from "./scanner.js";

const VISUAL_GLOB = "**/*.{png,jpg,jpeg,webp,bmp,pdf}";
const cache = new Map<string, OcrScanSnapshot>();
let collection: vscode.DiagnosticCollection;
let extensionRoot = "";

function root(): string { return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd(); }
function resolveTarget(value: string): string { return path.isAbsolute(value) ? value : path.resolve(root(), value); }
function configuredBinary(uri?: vscode.Uri): string | undefined {
  return vscode.workspace.getConfiguration("ocrXray", uri).get<string>("binaryPath", "").trim() || undefined;
}
function severity(value: XrayAnomaly["severity"]): vscode.DiagnosticSeverity {
  return value === "error" ? vscode.DiagnosticSeverity.Error : value === "warning" ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Information;
}
function update(target: string, snapshot: OcrScanSnapshot): void {
  cache.set(target, snapshot);
  const sidecar = `${target}.ocr.md`;
  collection.delete(vscode.Uri.file(target));
  collection.delete(vscode.Uri.file(sidecar));
  const uri = vscode.Uri.file(existsSync(sidecar) ? sidecar : target);
  collection.set(uri, snapshot.scan.anomalies.map((finding) => {
    const diagnostic = new vscode.Diagnostic(new vscode.Range(0, 0, 0, 1), `[${finding.code}] ${finding.message}`, severity(finding.severity));
    diagnostic.source = "OCR-X-RAY";
    diagnostic.code = finding.code;
    return diagnostic;
  }));
}
async function scan(target: string, silent = false, pages?: string): Promise<OcrScanSnapshot | undefined> {
  try {
    const resolved = resolveTarget(target);
    const snapshot = await scanVisualTarget(resolved, { extensionRoot, binaryPath: configuredBinary(vscode.Uri.file(resolved)), pages }, root());
    update(resolved, snapshot);
    if (!silent) void vscode.window.showInformationMessage(`OCR-X-RAY: ${snapshot.scan.summary.errorCount} error(s), ${snapshot.scan.summary.warningCount} warning(s).`);
    return snapshot;
  } catch (error: unknown) {
    void vscode.window.showErrorMessage(`OCR-X-RAY: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}
async function selectTarget(uri?: vscode.Uri): Promise<vscode.Uri | undefined> {
  if (uri) return uri;
  const active = vscode.window.activeTextEditor?.document.uri;
  if (active?.scheme === "file" && /\.(png|jpe?g|webp|bmp|pdf)$/i.test(active.fsPath)) return active;
  return (await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: false, filters: { "Visual assets": ["png", "jpg", "jpeg", "webp", "bmp", "pdf"] } }))?.[0];
}
function latest(): OcrScanSnapshot | undefined {
  const active = vscode.window.activeTextEditor?.document.uri.fsPath;
  return active ? cache.get(active) ?? cache.values().next().value : cache.values().next().value;
}

export function activate(context: vscode.ExtensionContext): void {
  extensionRoot = context.extensionPath;
  collection = vscode.languages.createDiagnosticCollection("ocr-xray");
  context.subscriptions.push(collection);

  context.subscriptions.push(
    vscode.commands.registerCommand("ocrXray.scanActive", async (uri?: vscode.Uri) => {
      const target = await selectTarget(uri);
      if (target) await scan(target.fsPath);
    }),
    vscode.commands.registerCommand("ocrXray.scanWorkspace", async () => {
      const files = await vscode.workspace.findFiles(VISUAL_GLOB, "**/{node_modules,dist,target,.git}/**", 100);
      for (const file of files) await scan(file.fsPath, true, file.fsPath.toLowerCase().endsWith(".pdf") ? `1-${vscode.workspace.getConfiguration("ocrXray", file).get<number>("maxPdfPagesOnSave", 10)}` : undefined);
      void vscode.window.showInformationMessage(`OCR-X-RAY scanned ${files.length} visual asset(s).`);
    }),
    vscode.commands.registerCommand("ocrXray.copyMarkdown", async (uri?: vscode.Uri) => {
      const target = await selectTarget(uri);
      if (!target) return;
      const markdown = await readVisualMarkdown(target.fsPath, root(), { extensionRoot, binaryPath: configuredBinary(target) });
      await vscode.env.clipboard.writeText(markdown);
      const document = await vscode.workspace.openTextDocument({ content: markdown, language: "markdown" });
      await vscode.window.showTextDocument(document);
      void vscode.window.showInformationMessage(`OCR-X-RAY copied Markdown from ${path.basename(target.fsPath)}.`);
    }),
    vscode.commands.registerCommand("ocrXray.readClipboard", async () => {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const target = path.join(root(), ".ocr-xray", "clipboard", `clipboard-${stamp}-${randomUUID()}.png`);
      try {
        await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "OCR-X-RAY: Reading clipboard image", cancellable: false }, async () => {
          await saveClipboardImage(target, root(), { extensionRoot, binaryPath: configuredBinary() });
          const markdown = await readVisualMarkdown(target, root(), { extensionRoot, binaryPath: configuredBinary() });
          await vscode.env.clipboard.writeText(markdown);
          await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ content: markdown, language: "markdown" }));
        });
        void vscode.window.showInformationMessage("OCR-X-RAY copied clipboard OCR as Markdown.");
      } catch (error: unknown) {
        void vscode.window.showErrorMessage(`OCR-X-RAY: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        await unlink(target).catch(() => undefined);
      }
    }),
    vscode.commands.registerCommand("ocrXray.convertFolder", async () => {
      const [selected] = (await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: false, openLabel: "Convert visual assets" })) ?? [];
      if (!selected) return;
      const files = await vscode.workspace.findFiles(new vscode.RelativePattern(selected, VISUAL_GLOB), "**/{node_modules,dist,target,.git,ocr-markdown}/**");
      if (files.length === 0) return void vscode.window.showInformationMessage("OCR-X-RAY found no supported images or PDFs.");
      const outputRoot = path.join(selected.fsPath, "ocr-markdown");
      let completed = 0;
      const errors: string[] = [];
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "OCR-X-RAY: Converting folder", cancellable: true }, async (progress, token) => {
        const pending = files.map((file) => file.fsPath);
        for (const source of pending) {
          if (token.isCancellationRequested) break;
          const controller = new AbortController();
          const cancellation = token.onCancellationRequested(() => controller.abort());
          try {
            await exportVisualTargets([source], selected.fsPath, outputRoot, {
              extensionRoot,
              binaryPath: configuredBinary(vscode.Uri.file(source)),
              signal: controller.signal
            });
            completed += 1;
          } catch (error: unknown) {
            if (!token.isCancellationRequested) errors.push(`${path.basename(source)}: ${error instanceof Error ? error.message : String(error)}`);
          } finally {
            cancellation.dispose();
          }
          progress.report({ increment: 100 / pending.length, message: `${completed}/${pending.length} ${path.basename(source)}` });
        }
      });
      if (completed > 0) await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(outputRoot));
      const message = errors.length > 0
        ? `OCR-X-RAY wrote ${completed}/${files.length} Markdown files. ${errors.length} failed; see OCR-X-RAY output for details.`
        : `OCR-X-RAY wrote ${completed}/${files.length} Markdown files to ${outputRoot}.`;
      if (errors.length > 0) console.error("OCR-X-RAY folder conversion errors", errors);
      void vscode.window.showInformationMessage(message);
    }),
    vscode.commands.registerCommand("ocrXray.rebuildGlossary", async () => {
      const result = await new OcrXrayRunner({ extensionRoot, binaryPath: configuredBinary() }).glossary(root());
      void vscode.window.showInformationMessage(`OCR-X-RAY indexed ${result.updated_files} file(s), ${result.total_unique_terms} term(s).`);
    }),
    vscode.commands.registerCommand("ocrXray.healActive", async (uri?: vscode.Uri) => {
      const target = await selectTarget(uri);
      if (!target) return;
      const result = await healVisualTarget(target.fsPath, root(), { extensionRoot, binaryPath: configuredBinary(target) });
      await scan(target.fsPath, true);
      void vscode.window.showInformationMessage(`OCR-X-RAY created safe OCR outputs for ${path.basename(target.fsPath)}.`);
      void result;
    }),
    vscode.commands.registerCommand("ocrXray.copyAiReport", async () => {
      const snapshot = latest();
      if (!snapshot) return void vscode.window.showInformationMessage("OCR-X-RAY: run a scan first.");
      await vscode.env.clipboard.writeText(JSON.stringify(snapshot.scan, null, 2));
    }),
    vscode.commands.registerCommand("ocrXray.saveAiReport", async () => {
      const snapshot = latest();
      if (!snapshot) return;
      const target = await vscode.window.showSaveDialog({ filters: { JSON: ["json"], Markdown: ["md"] }, saveLabel: "Save OCR-X-RAY Report" });
      if (!target) return;
      await writeFile(target.fsPath, target.fsPath.toLowerCase().endsWith(".md") ? renderScanMarkdown(snapshot.scan) : JSON.stringify(snapshot.scan, null, 2), "utf8");
      await vscode.window.showTextDocument(target);
    })
  );

  context.subscriptions.push(vscode.languages.registerCodeActionsProvider({ scheme: "file" }, {
    provideCodeActions(document, _range, actionContext) {
      if (!actionContext.diagnostics.some((item) => item.source === "OCR-X-RAY")) return [];
      const action = new vscode.CodeAction("OCR-X-RAY: Create sidecar and safe redaction copy", vscode.CodeActionKind.QuickFix);
      const target = document.uri.fsPath.endsWith(".ocr.md") ? document.uri.fsPath.slice(0, -".ocr.md".length) : document.uri.fsPath;
      action.command = { command: "ocrXray.healActive", title: action.title, arguments: [vscode.Uri.file(target)] };
      action.isPreferred = true;
      return [action];
    }
  }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }));

  const provider: vscode.McpServerDefinitionProvider<vscode.McpStdioServerDefinition> = {
    provideMcpServerDefinitions: () => [new vscode.McpStdioServerDefinition(
      "OCR-X-RAY",
      process.execPath,
      [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
      { ELECTRON_RUN_AS_NODE: "1", OCR_XRAY_EXTENSION_ROOT: extensionRoot, OCR_XRAY_WORKSPACE_ROOT: root() },
      String(context.extension.packageJSON.version)
    )]
  };
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider("ocr-xray.local", provider));

  context.subscriptions.push(
    vscode.lm.registerTool<{ path: string; pages?: string }>("ocrx_read", {
      prepareInvocation: (value) => ({ invocationMessage: `OCR-X-RAY: reading ${value.input.path}` }),
      invoke: async (value) => new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(await readVisualMarkdown(resolveTarget(value.input.path), root(), { extensionRoot, binaryPath: configuredBinary(), pages: value.input.pages }))])
    }),
    vscode.lm.registerTool<{ paths: string[]; pages?: string; expectTexts?: string[] }>("ocrx_scan", {
      prepareInvocation: (value) => ({ invocationMessage: `OCR-X-RAY: scanning ${value.input.paths.length} visual asset(s)` }),
      invoke: async (value) => {
        const scans = await Promise.all(value.input.paths.map(async (item) => (await scanVisualTarget(resolveTarget(item), { extensionRoot, binaryPath: configuredBinary(), pages: value.input.pages, expectTexts: value.input.expectTexts }, root())).scan));
        return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(JSON.stringify(scans, null, 2))]);
      }
    }),
    vscode.lm.registerTool<{ paths: string[]; redactPii?: boolean; sidecar?: boolean }>("ocrx_heal", {
      prepareInvocation: (value) => ({ invocationMessage: `OCR-X-RAY: creating safe OCR outputs for ${value.input.paths.length} asset(s)` }),
      invoke: async (value) => {
        const results = await Promise.all(value.input.paths.map((item) => healVisualTarget(resolveTarget(item), root(), { extensionRoot, binaryPath: configuredBinary(), redactPii: value.input.redactPii !== false, sidecar: value.input.sidecar !== false })));
        return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(JSON.stringify(results, null, 2))]);
      }
    }),
    vscode.lm.registerTool<{ action?: "build" }>("ocrx_glossary", {
      invoke: async () => new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(JSON.stringify(await new OcrXrayRunner({ extensionRoot, binaryPath: configuredBinary() }).glossary(root()), null, 2))])
    })
  );

  const watcher = vscode.workspace.createFileSystemWatcher(VISUAL_GLOB);
  const changed = (uri: vscode.Uri) => {
    if (!vscode.workspace.getConfiguration("ocrXray", uri).get<boolean>("autoScanOnSave", false)) return;
    const pages = uri.fsPath.toLowerCase().endsWith(".pdf") ? `1-${vscode.workspace.getConfiguration("ocrXray", uri).get<number>("maxPdfPagesOnSave", 10)}` : undefined;
    void scan(uri.fsPath, true, pages);
  };
  watcher.onDidCreate(changed);
  watcher.onDidChange(changed);
  context.subscriptions.push(watcher);
}

export function deactivate(): void { cache.clear(); }
