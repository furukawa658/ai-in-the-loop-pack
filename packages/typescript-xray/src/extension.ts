import path from "node:path";
import * as vscode from "vscode";
import type { XrayAnomaly } from "@ai-in-the-loop/xray-core";
import { healTypescript } from "./heal.js";
import { impactTypescript, symbolAt } from "./impact.js";
import { mapTypescript } from "./map.js";
import { scanTypescript } from "./scanner.js";
import type { TypescriptReport } from "./types.js";

let latest: TypescriptReport | undefined;
let collection: vscode.DiagnosticCollection;

function severity(value: XrayAnomaly["severity"]): vscode.DiagnosticSeverity {
  if (value === "error") return vscode.DiagnosticSeverity.Error;
  if (value === "warning") return vscode.DiagnosticSeverity.Warning;
  return vscode.DiagnosticSeverity.Information;
}

function update(report: TypescriptReport): void {
  latest = report;
  const byFile = new Map<string, vscode.Diagnostic[]>();
  for (const item of report.anomalies) {
    const line = (item.location?.line ?? 1) - 1;
    const column = (item.location?.column ?? 1) - 1;
    const diagnostic = new vscode.Diagnostic(new vscode.Range(line, column, line, column + 1), `[${item.code}] ${item.message}`, severity(item.severity));
    diagnostic.source = "TYPESCRIPT-X-RAY";
    diagnostic.code = item.code;
    const file = path.join(report.targetPath, String(item.evidence.file));
    byFile.set(file, [...(byFile.get(file) ?? []), diagnostic]);
  }
  collection.clear();
  for (const [file, diagnostics] of byFile) collection.set(vscode.Uri.file(file), diagnostics);
}

async function folder(): Promise<vscode.WorkspaceFolder | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
  const current = active ? vscode.workspace.getWorkspaceFolder(active) : undefined;
  if (current) return current;
  const folders = vscode.workspace.workspaceFolders ?? [];
  return folders.length > 1 ? vscode.window.showWorkspaceFolderPick() : folders[0];
}

async function show(value: unknown): Promise<void> {
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ language: "json", content: JSON.stringify(value, null, 2) }));
}

function command(id: string, run: (root: string) => Promise<void>): vscode.Disposable {
  return vscode.commands.registerCommand(id, async () => {
    const target = await folder();
    if (!target || target.uri.scheme !== "file") {
      void vscode.window.showInformationMessage("TYPESCRIPT-X-RAY: open a local folder first.");
      return;
    }
    try {
      await run(target.uri.fsPath);
    } catch (error: unknown) {
      void vscode.window.showErrorMessage(`TYPESCRIPT-X-RAY: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}

export function activate(context: vscode.ExtensionContext): void {
  collection = vscode.languages.createDiagnosticCollection("typescript-xray");
  context.subscriptions.push(
    collection,
    command("typescriptXray.scanWorkspace", async (root) => {
      const report = scanTypescript(root);
      update(report);
      void vscode.window.showInformationMessage(`TYPESCRIPT-X-RAY: ${report.summary.errorCount} error(s), ${report.summary.warningCount} warning(s) in ${report.summary.targetCount} file(s).`);
    }),
    command("typescriptXray.showMap", async (root) => show(mapTypescript(root))),
    command("typescriptXray.showImpact", async (root) => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.uri.scheme !== "file") throw new Error("Open a TypeScript file and place the cursor inside a declaration.");
      if (editor.document.isDirty && !(await editor.document.save())) return;
      const file = editor.document.uri.fsPath;
      const symbol = await vscode.window.showInputBox({ prompt: "Symbol (name or Class.member)", value: symbolAt(root, file, editor.selection.active.line + 1) });
      if (symbol) await show(impactTypescript(root, file, symbol));
    }),
    command("typescriptXray.healWorkspace", async (root) => {
      if (!(await vscode.workspace.saveAll(false))) return;
      const plan = await healTypescript(root, { dryRun: true });
      if (plan.status !== "planned") {
        void vscode.window.showInformationMessage(`TYPESCRIPT-X-RAY: ${plan.reason}`);
        return;
      }
      const choice = await vscode.window.showWarningMessage(`TYPESCRIPT-X-RAY: apply ${plan.edits.length} edit(s) to ${plan.files.length} file(s)?`, { modal: true }, "Apply");
      if (choice !== "Apply") return;
      const result = await healTypescript(root, { expectedHash: plan.after.targetHash });
      update(result.after);
      void vscode.window.showInformationMessage(`TYPESCRIPT-X-RAY: ${result.reason}`);
    }),
    vscode.commands.registerCommand("typescriptXray.copyAiReport", async () => {
      if (!latest) {
        void vscode.window.showInformationMessage("TYPESCRIPT-X-RAY: run a scan first.");
        return;
      }
      await vscode.env.clipboard.writeText(JSON.stringify(latest, null, 2));
    })
  );

  const provider: vscode.McpServerDefinitionProvider<vscode.McpStdioServerDefinition> = {
    provideMcpServerDefinitions: () => [new vscode.McpStdioServerDefinition(
      "TYPESCRIPT-X-RAY",
      process.execPath,
      [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
      {
        ELECTRON_RUN_AS_NODE: "1",
        TYPESCRIPT_XRAY_WORKSPACE_ROOT: (vscode.workspace.workspaceFolders ?? []).map((item) => item.uri.fsPath).join(path.delimiter)
      },
      String(context.extension.packageJSON.version)
    )]
  };
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider("typescript-xray.local", provider));
}

export function deactivate(): void {
  latest = undefined;
}
