import path from "node:path";
import * as vscode from "vscode";
import type { XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { probePage } from "./cdp.js";
import { repairHtml } from "./repair.js";
import type { A11yReport } from "./report.js";
import { scanHtml, type A11yScanOptions } from "./scanner.js";

let latest: A11yReport | undefined;
let collection: vscode.DiagnosticCollection;

function options(uri: vscode.Uri): A11yScanOptions {
  return { bestPractice: vscode.workspace.getConfiguration("a11yXray", uri).get<boolean>("bestPractice", false) };
}

function supported(uri: vscode.Uri): boolean {
  return uri.scheme === "file" && /\.html?$/i.test(uri.fsPath);
}

function severity(value: XrayAnomaly["severity"]): vscode.DiagnosticSeverity {
  if (value === "error") return vscode.DiagnosticSeverity.Error;
  if (value === "warning") return vscode.DiagnosticSeverity.Warning;
  return vscode.DiagnosticSeverity.Information;
}

function update(uri: vscode.Uri, report: A11yReport): void {
  latest = report;
  collection.set(uri, report.anomalies.map((item) => {
    const line = (item.location?.line ?? 1) - 1;
    const column = (item.location?.column ?? 1) - 1;
    const diagnostic = new vscode.Diagnostic(new vscode.Range(line, column, line, column + 1), `[${item.code}] ${item.message}`, severity(item.severity));
    diagnostic.source = "A11Y-X-RAY";
    diagnostic.code = item.code;
    return diagnostic;
  }));
}

function failed(error: unknown): void {
  void vscode.window.showErrorMessage(`A11Y-X-RAY: ${error instanceof Error ? error.message : String(error)}`);
}

function summary(report: A11yReport): void {
  void vscode.window.showInformationMessage(
    `A11Y-X-RAY: ${report.summary.errorCount} error(s), ${report.summary.warningCount} warning(s). Automated checks do not establish WCAG conformance.`
  );
}

async function scanUri(uri: vscode.Uri, silent = false): Promise<void> {
  try {
    const report = await scanHtml(uri.fsPath, options(uri));
    update(uri, report);
    if (!silent) summary(report);
  } catch (error: unknown) {
    failed(error);
  }
}

async function select(): Promise<vscode.Uri | undefined> {
  const active = vscode.window.activeTextEditor?.document;
  if (active && supported(active.uri)) {
    if (active.isDirty && !(await active.save())) return undefined;
    return active.uri;
  }
  return (await vscode.window.showOpenDialog({
    canSelectMany: false,
    filters: { HTML: ["html", "htm"] },
    title: "Select an HTML file for A11Y-X-RAY"
  }))?.[0];
}

export function activate(context: vscode.ExtensionContext): void {
  collection = vscode.languages.createDiagnosticCollection("a11y-xray");
  context.subscriptions.push(
    collection,
    vscode.commands.registerCommand("a11yXray.scanActive", async () => {
      const uri = await select();
      if (uri) await scanUri(uri);
    }),
    vscode.commands.registerCommand("a11yXray.probeCdp", async () => {
      const urlSubstr = await vscode.window.showInputBox({ prompt: "Part of the localhost or file page URL (blank when only one page is open)" });
      if (urlSubstr === undefined) return;
      const configuration = vscode.workspace.getConfiguration("a11yXray");
      try {
        latest = await probePage({
          urlSubstr: urlSubstr || undefined,
          cdpEndpoint: configuration.get<string>("cdpEndpoint"),
          bestPractice: configuration.get<boolean>("bestPractice", false)
        });
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ language: "json", content: JSON.stringify(latest, null, 2) }));
        summary(latest);
      } catch (error: unknown) {
        failed(error);
      }
    }),
    vscode.commands.registerCommand("a11yXray.repairActive", async () => {
      const uri = await select();
      if (!uri) return;
      const lang = await vscode.window.showInputBox({ prompt: "Language tag to add when <html lang> is missing (blank to skip)", placeHolder: "ja" });
      if (lang === undefined) return;
      try {
        const result = await repairHtml(uri.fsPath, { ...options(uri), lang: lang || undefined });
        update(uri, result.after);
        void vscode.window.showInformationMessage(`A11Y-X-RAY: ${result.actions.length && result.status === "applied" ? result.actions.join(" ") : result.reason}`);
      } catch (error: unknown) {
        failed(error);
      }
    }),
    vscode.commands.registerCommand("a11yXray.copyAiReport", async () => {
      if (!latest) {
        void vscode.window.showInformationMessage("A11Y-X-RAY: run a scan first.");
        return;
      }
      await vscode.env.clipboard.writeText(JSON.stringify(latest, null, 2));
    }),
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (supported(document.uri) && vscode.workspace.getConfiguration("a11yXray", document.uri).get<boolean>("autoScanOnSave", true)) {
        void scanUri(document.uri, true);
      }
    }),
    vscode.workspace.onDidDeleteFiles((event) => { for (const file of event.files) collection.delete(file); })
  );

  const provider: vscode.McpServerDefinitionProvider<vscode.McpStdioServerDefinition> = {
    provideMcpServerDefinitions: () => [new vscode.McpStdioServerDefinition(
      "A11Y-X-RAY",
      process.execPath,
      [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
      { ELECTRON_RUN_AS_NODE: "1" },
      String(context.extension.packageJSON.version)
    )]
  };
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider("a11y-xray.local", provider));
}

export function deactivate(): void {
  latest = undefined;
}
