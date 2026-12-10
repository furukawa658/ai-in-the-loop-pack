import { afterEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import readline from "node:readline";
import path from "node:path";

interface RpcResponse {
  jsonrpc: "2.0";
  id: number;
  result: unknown;
}

const children: ChildProcessWithoutNullStreams[] = [];

afterEach(async () => {
  while (children.length > 0) {
    const child = children.pop();
    if (!child || child.exitCode !== null || child.signalCode !== null) continue;
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));
  }
});

class McpClient {
  private nextId = 1;
  private readonly pending = new Map<number, (response: RpcResponse) => void>();
  readonly child: ChildProcessWithoutNullStreams;

  constructor() {
    this.child = spawn(process.execPath, [path.resolve("dist/cli.cjs"), "--mcp"], { stdio: ["pipe", "pipe", "pipe"] });
    children.push(this.child);
    const lines = readline.createInterface({ input: this.child.stdout, terminal: false });
    void (async () => {
      for await (const line of lines) {
        const response = JSON.parse(line) as RpcResponse;
        this.pending.get(response.id)?.(response);
        this.pending.delete(response.id);
      }
    })();
  }

  request(method: string, params?: Record<string, unknown>): Promise<RpcResponse> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }
}

describe("ChaosForge MCP stdio server", () => {
  it("starts, serves, records, and stops a deterministic mock server", async () => {
    const client = new McpClient();
    const initialize = await client.request("initialize");
    expect(initialize.result).toMatchObject({ serverInfo: { name: "chaos-forge-mcp" } });

    const listed = await client.request("tools/list");
    const listedText = JSON.stringify(listed.result);
    expect(listedText).toContain("start_chaos_proxy");
    expect(listedText).toContain("get_chaos_events");
    expect(findArraySchemasWithoutItems(listed.result)).toEqual([]);

    const started = await client.request("tools/call", { name: "start_chaos_proxy", arguments: { port: 0, profile: "passthrough" } });
    const startPayload = parseContent(started) as { status: string; url: string };
    expect(startPayload.status).toBe("started");
    expect(await (await fetch(`${startPayload.url}/mcp`)).json()).toEqual({ ok: true, path: "/mcp", source: "chaos-forge" });

    const events = await client.request("tools/call", { name: "get_chaos_events", arguments: { limit: 5 } });
    expect(parseContent(events)).toEqual([
      expect.objectContaining({ path: "/mcp", outcome: "mocked", replayCurl: expect.stringContaining("/mcp") })
    ]);

    const stopped = await client.request("tools/call", { name: "stop_chaos_proxy", arguments: {} });
    expect(parseContent(stopped)).toEqual({ status: "stopped" });

    client.child.kill("SIGTERM");
    await Promise.race([
      new Promise<void>((resolve) => client.child.once("exit", () => resolve())),
      new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("MCP process did not exit after SIGTERM")), 5000))
    ]);
  }, 20_000);
});

function parseContent(response: RpcResponse): unknown {
  const result = response.result as { content: Array<{ text: string }> };
  return JSON.parse(result.content[0]!.text);
}

function findArraySchemasWithoutItems(value: unknown, path = "root"): string[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => findArraySchemasWithoutItems(item, `${path}[${index}]`));
  if (!value || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  const failures = record.type === "array" && !("items" in record) ? [path] : [];
  return failures.concat(Object.entries(record).flatMap(([key, item]) => findArraySchemasWithoutItems(item, `${path}.${key}`)));
}
