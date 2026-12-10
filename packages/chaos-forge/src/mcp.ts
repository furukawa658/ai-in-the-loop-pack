import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { parseChaosForgeConfig } from "./config.ts";
import { profileRules } from "./profiles.ts";
import { ChaosForgeServer } from "./server.ts";
import type { ChaosRuleConfig } from "./types.ts";

interface JsonRpcRequest {
  id?: unknown;
  method?: string;
  params?: Record<string, unknown>;
}

const TOOL_VERSION = "0.1.1";

export function startMcpStdioServer(): void {
  let activeServer: ChaosForgeServer | undefined;
  const input = readline.createInterface({ input: process.stdin, terminal: false, crlfDelay: Number.POSITIVE_INFINITY });
  const send = (id: unknown, result: unknown): void => { process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`); };
  const sendError = (id: unknown, message: string): void => { process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: message }] } })}\n`); };

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      const stopping = activeServer?.stop();
      if (stopping) void stopping.finally(() => process.exit(0));
      else process.exit(0);
    });
  }

  void (async () => {
    for await (const line of input) {
      if (!line.trim()) continue;
      let request: JsonRpcRequest;
      try { request = JSON.parse(line) as JsonRpcRequest; } catch { continue; }
      if (request.id === undefined) continue;
      if (request.method === "initialize") {
        send(request.id, { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "chaos-forge-mcp", version: TOOL_VERSION } });
        continue;
      }
      if (request.method === "tools/list") {
        send(request.id, { tools: tools() });
        continue;
      }
      if (request.method !== "tools/call") continue;
      const toolName = String(request.params?.name ?? "");
      const args = (request.params?.arguments as Record<string, unknown> | undefined) ?? {};
      try {
        switch (toolName) {
          case "start_chaos_proxy": {
            if (activeServer) await activeServer.stop();
            const rawConfig = await configFromMcpArgs(args);
            activeServer = new ChaosForgeServer(parseChaosForgeConfig(rawConfig));
            const running = await activeServer.start();
            send(request.id, textResult({ status: "started", port: running.port, url: running.url, targetUrl: rawConfig.targetUrl ?? null, profile: rawConfig.profile ?? "custom" }));
            break;
          }
          case "set_chaos_rule": {
            if (!activeServer) throw new Error("ChaosForge server is not running.");
            const parsed = parseChaosForgeConfig({ port: 4020, rules: [{
              id: args.id,
              rule: args.rule,
              enabled: args.enabled ?? true,
              method: args.method ?? "*",
              pathPattern: args.pathPattern ?? "*",
              trigger: args.trigger,
              params: args.params
            }] });
            const ruleConfig = parsed.rules[0];
            if (!ruleConfig) throw new Error("A ChaosForge rule is required.");
            activeServer.upsertRule(ruleConfig);
            send(request.id, textResult({ status: "updated", rule: ruleConfig }));
            break;
          }
          case "get_chaos_events": {
            if (!activeServer) throw new Error("ChaosForge server is not running.");
            const limit = Math.trunc(numberArg(args.limit, 20, 1, 1000));
            send(request.id, textResult(activeServer.getTraces(limit)));
            break;
          }
          case "stop_chaos_proxy":
            if (activeServer) {
              await activeServer.stop();
              activeServer = undefined;
            }
            send(request.id, textResult({ status: "stopped" }));
            break;
          default:
            throw new Error(`Unknown ChaosForge tool: ${toolName}`);
        }
      } catch (error) {
        sendError(request.id, error instanceof Error ? error.message : String(error));
      }
    }
  })();
}

async function configFromMcpArgs(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const profile = typeof args.profile === "string" ? args.profile : "race-and-flaky";
  const workspaceRoot = process.env.CHAOSFORGE_WORKSPACE_ROOT || process.cwd();
  let loaded: Record<string, unknown> = {};
  if (typeof args.configPath === "string" && args.configPath.trim()) {
    const configPath = path.isAbsolute(args.configPath) ? args.configPath : path.join(workspaceRoot, args.configPath);
    loaded = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>;
  }
  return {
    ...loaded,
    port: numberArg(args.port, numberArg(loaded.port, 4020, 0, 65535), 0, 65535),
    targetUrl: args.targetUrl === "" ? undefined : (args.targetUrl ?? loaded.targetUrl),
    profile,
    rules: args.rules ?? loaded.rules ?? profileRules(profile),
    mockRoutes: args.mockRoutes ?? loaded.mockRoutes,
    traceFile: args.traceFile ?? loaded.traceFile
  };
}

function tools(): unknown[] {
  return [
    {
      name: "start_chaos_proxy",
      description: "Start a loopback-only deterministic ChaosForge reverse proxy or standalone mock server with CHAOS-001 through CHAOS-024.",
      inputSchema: { type: "object", properties: { port: { type: "number" }, targetUrl: { type: "string" }, profile: { type: "string" }, configPath: { type: "string" }, traceFile: { type: "string" }, mockRoutes: { type: "array", items: { type: "object" } }, rules: { type: "array", items: { type: "object" } } } }
    },
    {
      name: "set_chaos_rule",
      description: "Add or update one deterministic chaos rule on the running server.",
      inputSchema: { type: "object", required: ["id", "rule", "trigger"], properties: { id: { type: "string" }, rule: { type: "string" }, enabled: { type: "boolean" }, method: { type: "string" }, pathPattern: { type: "string" }, trigger: { type: "object" }, params: { type: "object" } } }
    },
    { name: "get_chaos_events", description: "Return recent deterministic injection traces and replay commands.", inputSchema: { type: "object", properties: { limit: { type: "number" } } } },
    { name: "stop_chaos_proxy", description: "Stop the active ChaosForge server and release its loopback port.", inputSchema: { type: "object", properties: {} } }
  ];
}

function textResult(value: unknown): unknown {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function numberArg(value: unknown, fallback: number, minimum: number, maximum: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value < minimum || value > maximum) throw new Error(`Number must be between ${minimum} and ${maximum}.`);
  return value;
}

export type { ChaosRuleConfig };
