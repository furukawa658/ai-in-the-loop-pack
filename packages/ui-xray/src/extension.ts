import { readFileSync } from "node:fs";
import path from "node:path";
import * as vscode from "vscode";
import { UiXrayAdapter, type UiScanSnapshot } from "./adapter.js";
import { formatUiScan } from "./diff.js";
import type { UiAction, UiScanOptions } from "./types.js";

let adapter: UiXrayAdapter | undefined;
let latest: UiScanSnapshot | undefined;

function currentAdapter(context: vscode.ExtensionContext): UiXrayAdapter {
  adapter ??= new UiXrayAdapter(context.extensionPath);
  return adapter;
}

function escapeHtml(value: string): string {
  return value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;");
}

function viewerHtml(snapshot: UiScanSnapshot): string {
  const image = snapshot.somPath ? `data:image/png;base64,${readFileSync(snapshot.somPath).toString("base64")}` : "";
  const rows = snapshot.data.elements.map((element) => `
    <tr class="${element.enabled ? "" : "disabled"}">
      <td class="id">${element.id}</td>
      <td>${escapeHtml(element.role)}</td>
      <td>${escapeHtml(element.name || "(empty)")}${element.value !== undefined ? `<div class="value">${escapeHtml(element.value)}</div>` : ""}</td>
      <td>${element.rect.x}, ${element.rect.y}, ${element.rect.w} x ${element.rect.h}</td>
      <td><span class="source ${element.source}">${element.source.toUpperCase()}</span></td>
    </tr>`).join("");
  const diagnostics = snapshot.diagnostics.length === 0
    ? '<div class="clean">No UI diagnostics</div>'
    : snapshot.diagnostics.map((diagnostic) => `<div class="diagnostic ${diagnostic.severity}"><strong>[${diagnostic.ruleId}]</strong> ${escapeHtml(diagnostic.message)} <span>${escapeHtml(diagnostic.location ?? "")}</span></div>`).join("");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style>
:root{color-scheme:light;--ink:#16181d;--muted:#68707d;--line:#d7dbe0;--paper:#fff;--wash:#f2f4f5;--cyan:#007f86;--magenta:#b31c68;--error:#b42318;--warning:#8a5a00}
*{box-sizing:border-box}body{margin:0;background:var(--wash);color:var(--ink);font:12px/1.45 Consolas,"Cascadia Code",monospace}header{display:flex;justify-content:space-between;gap:20px;padding:12px 14px;border-bottom:1px solid var(--line);background:var(--paper)}h1{margin:0;color:var(--cyan);font-size:13px}.meta{color:var(--muted)}main{padding:12px}.diagnostics{margin-bottom:10px}.clean,.diagnostic{padding:7px 9px;border-left:3px solid var(--cyan);background:#edf8f8}.diagnostic.error{border-color:var(--error);background:#fff1ef}.diagnostic.warning{border-color:var(--warning);background:#fff8df}.diagnostic span{color:var(--muted)}.grid{display:grid;grid-template-columns:${image ? "minmax(280px,1fr) minmax(420px,1.2fr)" : "1fr"};gap:10px;align-items:start}.panel{overflow:auto;max-height:calc(100vh - 110px);border:1px solid var(--line);background:var(--paper)}img{display:block;width:100%;height:auto}table{width:100%;border-collapse:collapse}th,td{padding:6px 7px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}th{position:sticky;top:0;background:var(--paper);color:var(--muted)}.disabled{opacity:.45}.id{color:var(--cyan);font-weight:700}.value{margin-top:2px;color:#235ea5}.source{font-weight:700}.source.ocr,.source.cdp{color:var(--magenta)}.source.uia{color:var(--cyan)}@media(max-width:800px){.grid{grid-template-columns:1fr}}
</style>
</head>
<body>
<header><h1>UI-X-RAY // ${escapeHtml(snapshot.data.window_title)}</h1><div class="meta">${snapshot.mode.toUpperCase()} | ${snapshot.data.elements.length} elements | ${snapshot.data.elapsed_ms}ms</div></header>
<main><section class="diagnostics">${diagnostics}</section><div class="grid">${image ? `<section class="panel"><img src="${image}" alt="Set-of-Mark overlay" /></section>` : ""}<section class="panel"><table><thead><tr><th>ID</th><th>Role</th><th>Name / value</th><th>Rect</th><th>Source</th></tr></thead><tbody>${rows}</tbody></table></section></div></main>
</body>
</html>`;
}

async function openViewer(snapshot: UiScanSnapshot): Promise<void> {
  latest = snapshot;
  const panel = vscode.window.createWebviewPanel("uiXrayViewer", `UI-X-RAY: ${snapshot.data.window_title}`, vscode.ViewColumn.Beside, { enableScripts: false });
  panel.webview.html = viewerHtml(snapshot);
}

async function scanWindow(context: vscode.ExtensionContext, mode: "uia" | "cdp"): Promise<void> {
  const title = await vscode.window.showInputBox({
    prompt: mode === "uia" ? "Window title substring (leave blank for foreground window)" : "CDP tab title substring",
    placeHolder: mode === "uia" ? "Customer Management" : "Chrome"
  });
  if (title === undefined) return;
  const options: UiScanOptions = mode === "cdp"
    ? { mode, windowTitle: title || undefined, cdpEndpoint: "http://127.0.0.1:9222" }
    : { mode, windowTitle: title || undefined, withSomImage: true };
  const snapshot = await currentAdapter(context).scan(title || (mode === "uia" ? "active window" : "cdp"), options);
  await openViewer(snapshot);
}

export function activate(context: vscode.ExtensionContext): void {
  const service = currentAdapter(context);
  context.subscriptions.push({ dispose: () => service.dispose() });

  context.subscriptions.push(
    vscode.commands.registerCommand("uiXray.scanWindow", () => scanWindow(context, "uia")),
    vscode.commands.registerCommand("uiXray.scanCdp", () => scanWindow(context, "cdp")),
    vscode.commands.registerCommand("uiXray.copyAiReport", async () => {
      if (!latest) {
        await vscode.window.showInformationMessage("UI-X-RAY: run a scan first.");
        return;
      }
      await vscode.env.clipboard.writeText(JSON.stringify(latest, null, 2));
    })
  );

  const provider: vscode.McpServerDefinitionProvider<vscode.McpStdioServerDefinition> = {
    provideMcpServerDefinitions: () => [new vscode.McpStdioServerDefinition(
      "UI-X-RAY",
      process.execPath,
      [context.asAbsolutePath(path.join("dist", "mcp.cjs"))],
      { ELECTRON_RUN_AS_NODE: "1" },
      String(context.extension.packageJSON.version)
    )]
  };
  context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider("ui-xray.local", provider));

  context.subscriptions.push(
    vscode.lm.registerTool<UiScanOptions>("ui_scan", {
      prepareInvocation: (invocation) => ({ invocationMessage: `UI-X-RAY: scanning ${invocation.input.windowTitle || invocation.input.urlSubstr || "active UI"}` }),
      invoke: async (invocation) => {
        const snapshot = await service.scan(invocation.input.windowTitle || invocation.input.urlSubstr || "active UI", invocation.input);
        latest = snapshot;
        const parts: Array<vscode.LanguageModelTextPart | vscode.LanguageModelDataPart> = [
          new vscode.LanguageModelTextPart([formatUiScan(snapshot.data), ...snapshot.diagnostics.map((item) => `! [${item.ruleId}/${item.severity}] ${item.message} (${item.location ?? ""})`)].join("\n"))
        ];
        if (snapshot.somPath) parts.push(vscode.LanguageModelDataPart.image(readFileSync(snapshot.somPath), "image/png"));
        return new vscode.LanguageModelToolResult(parts);
      }
    }),
    vscode.lm.registerTool<UiScanOptions>("ui_windows", {
      prepareInvocation: () => ({ invocationMessage: "UI-X-RAY: listing visible UI targets" }),
      invoke: async (invocation) => new vscode.LanguageModelToolResult([
        new vscode.LanguageModelTextPart(JSON.stringify(await service.windows(invocation.input), null, 2))
      ])
    }),
    vscode.lm.registerTool<{ path: string; format?: "json" | "markdown" }>("ui_snapshot", {
      prepareInvocation: (invocation) => ({ invocationMessage: `UI-X-RAY: saving UI snapshot to ${invocation.input.path}` }),
      invoke: async (invocation) => new vscode.LanguageModelToolResult([
        new vscode.LanguageModelTextPart(await service.saveLatestSnapshot(invocation.input.path, invocation.input.format))
      ])
    }),
    vscode.lm.registerTool<{ previousPath: string; currentPath: string }>("ui_compare", {
      prepareInvocation: () => ({ invocationMessage: "UI-X-RAY: comparing saved UI snapshots" }),
      invoke: async (invocation) => new vscode.LanguageModelToolResult([
        new vscode.LanguageModelTextPart(JSON.stringify(await service.compareSnapshotFiles(invocation.input.previousPath, invocation.input.currentPath), null, 2))
      ])
    }),
    vscode.lm.registerTool<{ path?: string }>("ui_history", {
      prepareInvocation: () => ({ invocationMessage: "UI-X-RAY: reading action history" }),
      invoke: async (invocation) => new vscode.LanguageModelToolResult([
        new vscode.LanguageModelTextPart(invocation.input.path ? await service.saveHistory(invocation.input.path) : JSON.stringify(service.history(), null, 2))
      ])
    }),
    vscode.lm.registerTool<{ id: number; action: UiAction; text?: string; waitMs?: number }>("ui_act", {
      prepareInvocation: (invocation) => ({ invocationMessage: `UI-X-RAY: ${invocation.input.action} on [${invocation.input.id}]` }),
      invoke: async (invocation) => new vscode.LanguageModelToolResult([
        new vscode.LanguageModelTextPart(await service.act(invocation.input.id, invocation.input.action, invocation.input.text, invocation.input.waitMs))
      ])
    })
  );
}

export function deactivate(): void {
  adapter?.dispose();
  adapter = undefined;
  latest = undefined;
}
