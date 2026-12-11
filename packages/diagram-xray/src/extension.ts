import * as vscode from "vscode";
import path from "node:path";
import { renderScanMarkdown, type ScanResult, type XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { repairDiagram, scanDiagram } from "./scanner.js";

const cache = new Map<string, ScanResult>();
let collection: vscode.DiagnosticCollection;
function severity(value: XrayAnomaly["severity"]): vscode.DiagnosticSeverity { return value === "error" ? vscode.DiagnosticSeverity.Error : value === "warning" ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Information; }
function supported(uri: vscode.Uri): boolean { return [".mmd", ".mermaid", ".svg", ".md", ".drawio", ".dio"].includes(path.extname(uri.fsPath).toLowerCase()); }
function isPlainSvg(uri: vscode.Uri): boolean { return uri.fsPath.toLowerCase().endsWith(".svg") && !uri.fsPath.toLowerCase().endsWith(".drawio.svg"); }
function update(uri: vscode.Uri, result: ScanResult): void {
  collection.set(uri, result.anomalies.map((item) => {
    const startLine = Math.max(0, (item.location?.line ?? 1) - 1);
    const endLine = Math.max(startLine, (item.location?.endLine ?? item.location?.line ?? 1) - 1);
    const diagnostic = new vscode.Diagnostic(new vscode.Range(startLine, 0, endLine, 1), `[${item.code}] ${item.message}`, severity(item.severity));
    diagnostic.source = "DIAGRAM-X-RAY";
    diagnostic.code = item.code;
    return diagnostic;
  }));
  cache.set(uri.fsPath, result);
}
async function select(): Promise<vscode.Uri | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
  if (active && supported(active)) return active;
  return (await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: false, canSelectMany: false, filters: { Diagrams: ["mmd", "mermaid", "svg", "md", "drawio", "dio"] }, title: "Select a diagram source for DIAGRAM-X-RAY" }))?.[0];
}
async function scanUri(uri: vscode.Uri, silent = false): Promise<ScanResult | undefined> {
  try {
    const result = await scanDiagram(uri.fsPath, { maxBytes: vscode.workspace.getConfiguration("diagramXray", uri).get<number>("maxBytes", 2 * 1024 * 1024) });
    update(uri, result);
    if (!silent) void vscode.window.showInformationMessage(`DIAGRAM-X-RAY: ${result.summary.errorCount} error(s), ${result.summary.warningCount} warning(s)`);
    return result;
  } catch (error: unknown) { void vscode.window.showErrorMessage(`DIAGRAM-X-RAY: ${error instanceof Error ? error.message : String(error)}`); return undefined; }
}
async function latest(): Promise<ScanResult | undefined> { const uri = vscode.window.activeTextEditor?.document.uri; if (uri && cache.has(uri.fsPath)) return cache.get(uri.fsPath); const selected = await select(); return selected ? scanUri(selected) : undefined; }
async function scanWorkspace(): Promise<void> { const files = await vscode.workspace.findFiles("**/*.{mmd,mermaid,svg,md,drawio,dio}", "**/{node_modules,dist,dist-ts,.git}/**", 200); for (const file of files) await scanUri(file, true); void vscode.window.showInformationMessage(`DIAGRAM-X-RAY scanned ${files.length} file(s).`); }
export function activate(context: vscode.ExtensionContext): void {
  collection = vscode.languages.createDiagnosticCollection("diagram-xray");
  context.subscriptions.push(collection);
  context.subscriptions.push(vscode.commands.registerCommand("diagramXray.scanActive", async () => { const uri = await select(); if (uri) await scanUri(uri); }));
  context.subscriptions.push(vscode.commands.registerCommand("diagramXray.scanWorkspace", scanWorkspace));
  context.subscriptions.push(vscode.commands.registerCommand("diagramXray.repairActive", async () => { const uri = await select(); if (!uri || isPlainSvg(uri)) { void vscode.window.showWarningMessage("DIAGRAM-X-RAY repairs Mermaid and draw.io geometry; plain SVG findings require source regeneration."); return; } const result = await repairDiagram(uri.fsPath); update(uri, result.after); void vscode.window.showInformationMessage(result.modified ? `DIAGRAM-X-RAY applied ${result.actions.length} bounded repair(s).` : "DIAGRAM-X-RAY found no eligible diagram repair."); }));
  context.subscriptions.push(vscode.commands.registerCommand("diagramXray.copyAiReport", async () => { const result = await latest(); if (result) await vscode.env.clipboard.writeText(JSON.stringify(result, null, 2)); }));
  context.subscriptions.push(vscode.commands.registerCommand("diagramXray.saveAiReport", async () => { const result = await latest(); if (!result) return; const target = await vscode.window.showSaveDialog({ filters: { JSON: ["json"], Markdown: ["md"] }, saveLabel: "Save DIAGRAM-X-RAY Report" }); if (!target) return; await vscode.workspace.fs.writeFile(target, Buffer.from(target.fsPath.toLowerCase().endsWith(".md") ? renderScanMarkdown(result) : JSON.stringify(result, null, 2), "utf8")); await vscode.window.showTextDocument(target); }));
  const provider: vscode.McpServerDefinitionProvider<vscode.McpStdioServerDefinition> = { provideMcpServerDefinitions: () => [new vscode.McpStdioServerDefinition("DIAGRAM-X-RAY", process.execPath, [context.asAbsolutePath(path.join("dist", "mcp.cjs"))], { ELECTRON_RUN_AS_NODE: "1", DIAGRAMX_WORKSPACE_ROOT: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "" }, String(context.extension.packageJSON.version))] };
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider("diagram-xray.local", provider));
  const watcher = vscode.workspace.createFileSystemWatcher("**/*.{mmd,mermaid,svg,md,drawio,dio}"); context.subscriptions.push(watcher, watcher.onDidChange((uri) => { if (vscode.workspace.getConfiguration("diagramXray", uri).get<boolean>("autoScanOnSave", true)) void scanUri(uri, true); }));
}
export function deactivate(): void { cache.clear(); }
