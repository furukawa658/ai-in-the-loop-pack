import * as vscode from "vscode";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { scanZodSource, ZodDiagnostic } from "./analyzer";
import { applyZodFixes, compileZodForLlmProvider, fuzzZodSchemas, LlmProvider, previewZodAsJsonSchema, sliceZodSchema } from "./tools";

interface McpProviderApi { registerMcpServerDefinitionProvider(id: string, provider: object): vscode.Disposable }
interface ToolInput { filePath?: string; schemaName?: string; provider?: LlmProvider }
interface ToolApi {
  registerTool(name: string, tool: { invoke(options: { input: ToolInput; token: vscode.CancellationToken }): Promise<unknown> }): vscode.Disposable;
}

function diagnosticRange(document: vscode.TextDocument, diagnostic: ZodDiagnostic): vscode.Range {
  return new vscode.Range(document.positionAt(diagnostic.start), document.positionAt(diagnostic.end));
}

function severity(value: ZodDiagnostic["severity"]): vscode.DiagnosticSeverity {
  if (value === "error") return vscode.DiagnosticSeverity.Error;
  if (value === "warning") return vscode.DiagnosticSeverity.Warning;
  return vscode.DiagnosticSeverity.Information;
}

function vscodeDiagnostic(document: vscode.TextDocument, item: ZodDiagnostic): vscode.Diagnostic {
  const diagnostic = new vscode.Diagnostic(diagnosticRange(document, item), item.message, severity(item.severity));
  diagnostic.code = item.code;
  diagnostic.source = "ZOD-X-RAY";
  return diagnostic;
}

class ZodQuickFixProvider implements vscode.CodeActionProvider {
  private readonly cache: Map<string, ZodDiagnostic[]>;

  constructor(cache: Map<string, ZodDiagnostic[]>) {
    this.cache = cache;
  }

  provideCodeActions(document: vscode.TextDocument, _range: vscode.Range, context: vscode.CodeActionContext): vscode.CodeAction[] {
    const diagnostics = this.cache.get(document.uri.toString()) ?? [];
    return context.diagnostics.flatMap((published) => {
      const match = diagnostics.find((item) => item.code === published.code && diagnosticRange(document, item).intersection(published.range));
      return (match?.fixes ?? []).map((fix) => {
        const action = new vscode.CodeAction(fix.title, vscode.CodeActionKind.QuickFix);
        action.edit = new vscode.WorkspaceEdit();
        action.edit.replace(document.uri, new vscode.Range(document.positionAt(fix.start), document.positionAt(fix.end)), fix.newText);
        action.diagnostics = [published];
        return action;
      });
    });
  }
}

function jsonResult(value: unknown): unknown {
  const Result = (vscode as unknown as { LanguageModelToolResult: new (parts: unknown[]) => unknown }).LanguageModelToolResult;
  const Part = (vscode as unknown as { LanguageModelTextPart: new (text: string) => unknown }).LanguageModelTextPart;
  return new Result([new Part(JSON.stringify(value, null, 2))]);
}

async function documentFor(input: ToolInput): Promise<vscode.TextDocument | undefined> {
  const target = input.filePath;
  if (!target) return vscode.window.activeTextEditor?.document;
  const root = vscode.workspace.workspaceFolders?.[0];
  if (!root) return undefined;
  return vscode.workspace.openTextDocument(vscode.Uri.joinPath(root.uri, target));
}

export function activate(context: vscode.ExtensionContext): void {
  const diagnostics = vscode.languages.createDiagnosticCollection("zod-xray");
  const cache = new Map<string, ZodDiagnostic[]>();
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 95);
  status.command = "zod-xray.scanDocument";
  let timer: NodeJS.Timeout | undefined;

  const scan = (document: vscode.TextDocument): ZodDiagnostic[] => {
    if (!["typescript", "typescriptreact"].includes(document.languageId)) return [];
    const enabled = vscode.workspace.getConfiguration("zod-xray", document.uri).get("enabled", true);
    if (!enabled) {
      cache.delete(document.uri.toString());
      diagnostics.delete(document.uri);
      status.hide();
      return [];
    }
    const items = scanZodSource(document.fileName, document.getText());
    cache.set(document.uri.toString(), items);
    diagnostics.set(document.uri, items.map((item) => vscodeDiagnostic(document, item)));
    const openItems = [...cache.values()].reduce((sum, current) => sum + current.length, 0);
    status.text = `$(telescope) ${openItems}`;
    status.tooltip = `ZOD-X-RAY: ${openItems} open diagnostic${openItems === 1 ? "" : "s"}`;
    status.show();
    return items;
  };
  const schedule = (document: vscode.TextDocument) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => scan(document), 200);
  };

  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const serverPath = join(context.extensionUri.fsPath, "dist", "mcp.cjs");
  if (root && existsSync(serverPath)) {
    const Definition = (vscode as unknown as { McpStdioServerDefinition: new (label: string, command: string, args?: string[], env?: Record<string, string | number | null>, version?: string) => unknown }).McpStdioServerDefinition;
    const lm = vscode.lm as unknown as McpProviderApi;
    context.subscriptions.push(lm.registerMcpServerDefinitionProvider("shunsukef.zod-xray-mcp", {
      provideMcpServerDefinitions: () => [new Definition("ZOD-X-RAY MCP", process.execPath, [serverPath, "--workspace", root], { ELECTRON_RUN_AS_NODE: "1" }, "0.1.2")],
    }));
  }

  const tools = vscode.lm as unknown as ToolApi;
  const tool = (name: string, operation: (document: vscode.TextDocument, input: ToolInput) => unknown): vscode.Disposable => tools.registerTool(name, {
    invoke: async ({ input }) => {
      const document = await documentFor(input);
      if (!document) return jsonResult({ error: "Open a workspace and provide a valid filePath." });
      return jsonResult(operation(document, input));
    },
  });
  context.subscriptions.push(
    tool("zod_scan", (document) => ({ filePath: document.fileName, diagnostics: scanZodSource(document.fileName, document.getText()) })),
    tool("zod_heal", (document) => applyZodFixes(document.fileName, document.getText())),
    tool("zod_preview", (document, input) => previewZodAsJsonSchema(document.fileName, document.getText(), input.schemaName)),
    tool("zod_fuzz", (document, input) => fuzzZodSchemas(document.fileName, document.getText(), input.schemaName)),
    tool("zod_compile_llm_schema", (document, input) => compileZodForLlmProvider(document.fileName, document.getText(), input.schemaName ?? "", input.provider ?? "universal")),
    tool("zod_slice", (document, input) => sliceZodSchema(document.fileName, document.getText(), input.schemaName ?? "")),
  );

  context.subscriptions.push(
    diagnostics, status,
    { dispose: () => { if (timer) clearTimeout(timer); } },
    vscode.languages.registerCodeActionsProvider([{ language: "typescript" }, { language: "typescriptreact" }], new ZodQuickFixProvider(cache), { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
    vscode.workspace.onDidOpenTextDocument(schedule),
    vscode.workspace.onDidChangeTextDocument((event) => schedule(event.document)),
    vscode.workspace.onDidSaveTextDocument(scan),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("zod-xray")) for (const document of vscode.workspace.textDocuments) scan(document);
    }),
    vscode.workspace.onDidCloseTextDocument((document) => { cache.delete(document.uri.toString()); diagnostics.delete(document.uri); }),
    vscode.commands.registerCommand("zod-xray.scanDocument", async () => {
      const document = vscode.window.activeTextEditor?.document;
      if (!document) return;
      const count = scan(document).length;
      await vscode.window.showInformationMessage(`ZOD-X-RAY found ${count} diagnostic${count === 1 ? "" : "s"}.`);
    }),
    vscode.commands.registerCommand("zod-xray.scanWorkspace", async () => {
      const files = await vscode.workspace.findFiles("**/*.{ts,tsx}", "**/{node_modules,dist,out,coverage}/**", 2000);
      for (const uri of files) scan(await vscode.workspace.openTextDocument(uri));
      await vscode.window.showInformationMessage(`ZOD-X-RAY scanned ${files.length} TypeScript files.`);
    }),
    vscode.commands.registerCommand("zod-xray.healDocument", async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      const healed = applyZodFixes(editor.document.fileName, editor.document.getText());
      if (healed.appliedFixes === 0) { await vscode.window.showInformationMessage("ZOD-X-RAY found no deterministic repairs."); return; }
      const edit = new vscode.WorkspaceEdit();
      edit.replace(editor.document.uri, new vscode.Range(editor.document.positionAt(0), editor.document.positionAt(editor.document.getText().length)), healed.source);
      await vscode.workspace.applyEdit(edit);
      await vscode.window.showInformationMessage(`ZOD-X-RAY applied ${healed.appliedFixes} deterministic repair${healed.appliedFixes === 1 ? "" : "s"}.`);
    }),
    vscode.commands.registerCommand("zod-xray.copyMcpConfig", async () => {
      if (!root || !existsSync(serverPath)) {
        await vscode.window.showWarningMessage("Open a trusted workspace before copying ZOD-X-RAY MCP configuration.");
        return;
      }
      const config = JSON.stringify({ servers: { "zod-xray": { type: "stdio", command: process.execPath, args: [serverPath, "--workspace", root], env: { ELECTRON_RUN_AS_NODE: "1" } } } }, null, 2);
      await vscode.env.clipboard.writeText(config);
      await vscode.window.showInformationMessage("ZOD-X-RAY MCP configuration copied to the clipboard.");
    }),
  );
  for (const document of vscode.workspace.textDocuments) schedule(document);
}

export function deactivate(): void {}
