import fs from "node:fs";
import path from "node:path";
import * as vscode from "vscode";
import { parseChaosForgeConfig, resolveWorkspaceConfigPath } from "./config.ts";
import { profileRules, BUILTIN_PROFILES } from "./profiles.ts";
import { ChaosForgeServer } from "./server.ts";
import type { ChaosTraceEvent } from "./types.ts";

class ChaosEventItem extends vscode.TreeItem {
  readonly trace: ChaosTraceEvent;

  constructor(trace: ChaosTraceEvent) {
    super(`[${trace.requestId}] ${trace.method} ${trace.path}`, vscode.TreeItemCollapsibleState.None);
    this.trace = trace;
    this.description = trace.appliedChaos ? `${trace.appliedChaos} ${trace.statusCode ?? "RST"} ${trace.latencyMs}ms` : `${trace.outcome} ${trace.statusCode ?? "-"} ${trace.latencyMs}ms`;
    this.tooltip = `${trace.detail}\n\n${trace.replayCurl}`;
    this.contextValue = "chaosEvent";
    this.iconPath = new vscode.ThemeIcon(trace.outcome === "socket-destroyed" ? "plug" : trace.appliedChaos ? "flame" : "pass");
  }
}

class ChaosEventProvider implements vscode.TreeDataProvider<ChaosEventItem> {
  private readonly changed = new vscode.EventEmitter<void>();
  private readonly server: () => ChaosForgeServer | undefined;
  readonly onDidChangeTreeData = this.changed.event;

  constructor(server: () => ChaosForgeServer | undefined) {
    this.server = server;
  }

  refresh(): void { this.changed.fire(); }
  getTreeItem(item: ChaosEventItem): ChaosEventItem { return item; }
  getChildren(): ChaosEventItem[] {
    return (this.server()?.getTraces(50) ?? []).slice().reverse().map((trace) => new ChaosEventItem(trace));
  }
}

export function activate(context: vscode.ExtensionContext): void {
  let server: ChaosForgeServer | undefined;
  let profile = vscode.workspace.getConfiguration("chaosForge").get<string>("defaultProfile", "race-and-flaky");
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 95);
  status.command = "chaosForge.switchProfile";
  context.subscriptions.push(status);
  const provider = new ChaosEventProvider(() => server);
  context.subscriptions.push(vscode.window.registerTreeDataProvider("chaosForge.eventsView", provider));

  const updateStatus = (): void => {
    const config = vscode.workspace.getConfiguration("chaosForge");
    const target = config.get<string>("targetUrl", "").trim();
    status.text = server ? "$(flame)" : "$(circle-slash)";
    status.tooltip = server
      ? `ChaosForge: Running on port ${config.get<number>("port", 4020)}; ${target ? `proxy target ${target}` : "standalone mock"}; profile ${profile}`
      : "ChaosForge: Off";
    status.backgroundColor = server ? new vscode.ThemeColor("statusBarItem.warningBackground") : undefined;
    status.show();
  };

  const start = async (): Promise<void> => {
    if (server) await server.stop();
    const settings = vscode.workspace.getConfiguration("chaosForge");
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    let loaded: Record<string, unknown> = {};
    const configPath = settings.get<string>("configPath", "chaos-forge.json");
    if (root) {
      const fullPath = resolveWorkspaceConfigPath(root, configPath);
      if (fs.existsSync(fullPath)) loaded = JSON.parse(fs.readFileSync(fullPath, "utf8")) as Record<string, unknown>;
    }
    const configuredTarget = settings.get<string>("targetUrl", "").trim();
    const config = parseChaosForgeConfig({
      ...loaded,
      port: settings.get<number>("port", 4020),
      targetUrl: configuredTarget || loaded.targetUrl,
      profile,
      rules: loaded.rules ?? profileRules(profile)
    });
    server = new ChaosForgeServer(config);
    const running = await server.start();
    updateStatus();
    provider.refresh();
    void vscode.window.showInformationMessage(`ChaosForge started on ${running.url} with ${profile}.`);
  };

  const timer = setInterval(() => { if (server) provider.refresh(); }, 1500);
  context.subscriptions.push({ dispose: () => clearInterval(timer) });
  context.subscriptions.push(
    vscode.commands.registerCommand("chaosForge.start", start),
    vscode.commands.registerCommand("chaosForge.stop", async () => {
      if (server) await server.stop();
      server = undefined;
      updateStatus();
      provider.refresh();
      void vscode.window.showInformationMessage("ChaosForge stopped.");
    }),
    vscode.commands.registerCommand("chaosForge.switchProfile", async () => {
      const selected = await vscode.window.showQuickPick([...Object.keys(BUILTIN_PROFILES), "Stop Server"], { placeHolder: "Select a deterministic ChaosForge profile" });
      if (!selected) return;
      if (selected === "Stop Server") await vscode.commands.executeCommand("chaosForge.stop");
      else { profile = selected; await start(); }
    }),
    vscode.commands.registerCommand("chaosForge.refreshEvents", () => provider.refresh()),
    vscode.commands.registerCommand("chaosForge.copyReplayCurl", async (item?: ChaosEventItem) => {
      if (!item) return;
      await vscode.env.clipboard.writeText(item.trace.replayCurl);
      void vscode.window.showInformationMessage(`Copied replay command for ${item.trace.requestId}.`);
    }),
    vscode.commands.registerCommand("chaosForge.copyMcpConfig", async () => {
      const config = { servers: { "chaos-forge": { type: "stdio", command: process.execPath, args: [context.asAbsolutePath(path.join("dist", "cli.cjs")), "--mcp"], env: { ELECTRON_RUN_AS_NODE: "1", CHAOSFORGE_WORKSPACE_ROOT: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "" } } } };
      await vscode.env.clipboard.writeText(`${JSON.stringify(config, null, 2)}\n`);
      void vscode.window.showInformationMessage("Copied the ChaosForge MCP server configuration.");
    })
  );

  const mcpProvider: vscode.McpServerDefinitionProvider<vscode.McpStdioServerDefinition> = {
    provideMcpServerDefinitions: () => [new vscode.McpStdioServerDefinition("ChaosForge", process.execPath, [context.asAbsolutePath(path.join("dist", "cli.cjs")), "--mcp"], { ELECTRON_RUN_AS_NODE: "1", CHAOSFORGE_WORKSPACE_ROOT: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "" }, String(context.extension.packageJSON.version))]
  };
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider("chaos-forge.local", mcpProvider));
  updateStatus();
}

export async function deactivate(): Promise<void> {}
