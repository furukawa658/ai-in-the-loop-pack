#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseChaosForgeConfig } from "./config.ts";
import { startMcpStdioServer } from "./mcp.ts";
import { profileRules } from "./profiles.ts";
import { ChaosForgeServer } from "./server.ts";
import type { ChaosForgeConfig, ChaosTraceEvent } from "./types.ts";

interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.flags.mcp || args.command === "mcp") {
    startMcpStdioServer();
    return;
  }
  if (args.command === "replay") {
    const tracePath = flag(args, "trace") ?? ".chaos-trace.jsonl";
    const requestId = flag(args, "request-id");
    const records = fs.readFileSync(tracePath, "utf8").split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line) as ChaosTraceEvent);
    const record = requestId ? records.find((item) => item.requestId === requestId) : records.at(-1);
    if (!record) throw new Error(`No ChaosForge trace matched${requestId ? ` ${requestId}` : ""}.`);
    process.stdout.write(`${JSON.stringify(record, null, 2)}\n${record.replayCurl}\n`);
    return;
  }
  if (args.command !== "proxy" && args.command !== "serve") {
    printHelp();
    return;
  }
  const config = loadConfig(args);
  const server = new ChaosForgeServer(config);
  const running = await server.start();
  process.stdout.write(`ChaosForge listening on ${running.url}${config.targetUrl ? ` -> ${config.targetUrl}` : " (mock mode)"} [${config.profile ?? "custom"}]\n`);
  const shutdown = (): void => { void server.stop().finally(() => process.exit(0)); };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

function parseArgs(argv: string[]): ParsedArgs {
  const flags: Record<string, string | boolean> = {};
  const positionals: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token) continue;
    if (token.startsWith("--")) {
      const separator = token.indexOf("=");
      if (separator > 0) flags[token.slice(2, separator)] = token.slice(separator + 1);
      else {
        const next = argv[index + 1];
        if (next && !next.startsWith("--")) { flags[token.slice(2)] = next; index += 1; }
        else flags[token.slice(2)] = true;
      }
    } else positionals.push(token);
  }
  return { command: positionals[0] ?? "help", positionals: positionals.slice(1), flags };
}

function loadConfig(args: ParsedArgs): ChaosForgeConfig {
  const profile = flag(args, "profile") ?? "race-and-flaky";
  let loaded: Record<string, unknown> = {};
  const configPath = flag(args, "config");
  if (configPath) loaded = JSON.parse(fs.readFileSync(path.resolve(configPath), "utf8")) as Record<string, unknown>;
  const targetUrl = flag(args, "target") ?? (typeof loaded.targetUrl === "string" ? loaded.targetUrl : undefined);
  if (args.command === "proxy" && !targetUrl) throw new Error("proxy requires --target <loopback URL> or a config targetUrl.");
  const port = Number(flag(args, "port") ?? loaded.port ?? 4020);
  return parseChaosForgeConfig({
    ...loaded,
    port,
    targetUrl: args.command === "serve" && !targetUrl ? undefined : targetUrl,
    profile,
    rules: loaded.rules ?? profileRules(profile),
    traceFile: flag(args, "trace") ?? loaded.traceFile
  });
}

function flag(args: ParsedArgs, name: string): string | undefined {
  const value = args.flags[name];
  return typeof value === "string" ? value : undefined;
}

function printHelp(): void {
  process.stdout.write(`ChaosForge 0.1.1
Usage:
  chaos-forge proxy --target http://127.0.0.1:5000 [--port 4020] [--profile race-and-flaky]
  chaos-forge serve [--config chaos-forge.json] [--port 4020] [--profile passthrough]
  chaos-forge replay --trace .chaos-trace.jsonl --request-id cf_0004
  chaos-forge --mcp
`);
}

void main().catch((error: unknown) => {
  process.stderr.write(`ChaosForge: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
