import * as path from 'node:path';
import * as vscode from 'vscode';
import { MockXrayAdapter, type XrayDiagnostic } from './adapter.js';

const collection = vscode.languages.createDiagnosticCollection('mock-xray');

function schemaPaths(document: vscode.TextDocument): string[] {
  const configured = vscode.workspace.getConfiguration('mockXray', document.uri).get<string[]>('schemaPaths', []);
  const root = vscode.workspace.getWorkspaceFolder(document.uri)?.uri.fsPath ?? path.dirname(document.fileName);
  return configured.map((entry) => (path.isAbsolute(entry) ? entry : path.join(root, entry)));
}

function isFixture(document: vscode.TextDocument): boolean {
  return document.languageId.startsWith('json') && /\.fixtures?\.json$/i.test(document.fileName);
}

function toDiagnostic(item: XrayDiagnostic): vscode.Diagnostic {
  const line = Math.max(0, item.line - 1);
  const column = Math.max(0, item.column - 1);
  const severity = item.severity === 'error'
    ? vscode.DiagnosticSeverity.Error
    : item.severity === 'warning' ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Information;
  const diagnostic = new vscode.Diagnostic(new vscode.Range(line, column, line, column + 1), item.message, severity);
  diagnostic.source = 'MOCK-X-RAY';
  diagnostic.code = item.ruleId;
  return diagnostic;
}

function update(document: vscode.TextDocument): number | undefined {
  if (!isFixture(document)) return undefined;
  const adapter = new MockXrayAdapter({ schemaPaths: schemaPaths(document) });
  const result = adapter.scan(document.fileName);
  collection.set(document.uri, result.diagnostics.map(toDiagnostic));
  return Number(result.metadata.edgeCoverageScore ?? 0);
}

async function activeFixture(): Promise<vscode.TextDocument | undefined> {
  const document = vscode.window.activeTextEditor?.document;
  if (!document || !isFixture(document)) {
    void vscode.window.showWarningMessage('Open a *.fixtures.json file first.');
    return undefined;
  }
  return document;
}

export function activate(context: vscode.ExtensionContext): void {
  const mcpEnv = (): Record<string, string> => ({
    ELECTRON_RUN_AS_NODE: '1',
    MOCKXRAY_WORKSPACE_ROOT: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? ''
  });
  const mcpArgs = (): string[] => [context.asAbsolutePath(path.join('dist', 'cli.cjs')), '--mcp'];

  context.subscriptions.push(collection);
  context.subscriptions.push(vscode.commands.registerCommand('mockXray.scanActive', async () => {
    const document = await activeFixture();
    if (!document) return;
    const score = update(document);
    void vscode.window.showInformationMessage(`MOCK-X-RAY edge coverage score: ${score ?? 0}/100.`);
  }));
  context.subscriptions.push(vscode.commands.registerCommand('mockXray.healActive', async () => {
    const document = await activeFixture();
    if (!document) return;
    await document.save();
    const adapter = new MockXrayAdapter({ schemaPaths: schemaPaths(document) });
    const result = adapter.applyAutoFixes(document.fileName);
    await vscode.commands.executeCommand('workbench.action.files.revert');
    update(document);
    void vscode.window.showInformationMessage(`MOCK-X-RAY appended ${result.addedRecords} record(s): score ${result.beforeScore} -> ${result.afterScore}.`);
  }));
  context.subscriptions.push(vscode.commands.registerCommand('mockXray.copyMcpConfig', async () => {
    const configuration = { servers: { 'mock-xray': { type: 'stdio', command: process.execPath, args: mcpArgs(), env: mcpEnv() } } };
    await vscode.env.clipboard.writeText(`${JSON.stringify(configuration, null, 2)}\n`);
    void vscode.window.showInformationMessage('MOCK-X-RAY copied the MCP server configuration.');
  }));
  context.subscriptions.push(vscode.workspace.onDidOpenTextDocument(update));
  context.subscriptions.push(vscode.workspace.onDidSaveTextDocument((document) => {
    if (vscode.workspace.getConfiguration('mockXray', document.uri).get<boolean>('autoScanOnSave', true)) update(document);
  }));
  vscode.workspace.textDocuments.forEach(update);

  const provider: vscode.McpServerDefinitionProvider<vscode.McpStdioServerDefinition> = {
    provideMcpServerDefinitions: () => [new vscode.McpStdioServerDefinition(
      'MOCK-X-RAY', process.execPath, mcpArgs(), mcpEnv(), String(context.extension.packageJSON.version)
    )]
  };
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider('mock-xray.local', provider));
}

export function deactivate(): void {
  collection.clear();
}
