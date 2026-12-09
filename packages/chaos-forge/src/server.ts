import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import type { ChaosForgeConfig, ChaosRuleConfig, ChaosTraceEvent } from "./types.ts";
import { ChaosForgeEngine } from "./engine.ts";
import { DeterministicScheduler } from "./scheduler.ts";

export interface RunningChaosForgeServer {
  port: number;
  url: string;
  getRules(): ChaosRuleConfig[];
  upsertRule(rule: ChaosRuleConfig): void;
  removeRule(id: string): boolean;
  getTraces(limit?: number): ChaosTraceEvent[];
  stop(): Promise<void>;
}

export class ChaosForgeServer {
  private readonly scheduler = new DeterministicScheduler();
  private readonly engine = new ChaosForgeEngine(this.scheduler);
  private readonly traces: ChaosTraceEvent[] = [];
  private readonly requests = new Set<Promise<void>>();
  private server?: http.Server;
  private actualPort = 0;
  private sequence = 0;
  private readonly config: ChaosForgeConfig;

  constructor(config: ChaosForgeConfig) {
    this.config = config;
  }

  getRules(): ChaosRuleConfig[] {
    return this.config.rules.map(cloneRule);
  }

  upsertRule(rule: ChaosRuleConfig): void {
    const index = this.config.rules.findIndex((candidate) => candidate.id === rule.id);
    if (index >= 0) this.config.rules[index] = cloneRule(rule);
    else this.config.rules.push(cloneRule(rule));
  }

  removeRule(id: string): boolean {
    const previousLength = this.config.rules.length;
    this.config.rules = this.config.rules.filter((rule) => rule.id !== id);
    return this.config.rules.length !== previousLength;
  }

  getTraces(limit = 50): ChaosTraceEvent[] {
    return this.traces.slice(-Math.max(1, limit));
  }

  async start(): Promise<RunningChaosForgeServer> {
    if (this.server) return this.runningHandle();
    const server = http.createServer((request, response) => {
      const operation = this.handleRequest(request, response).catch((error: unknown) => {
        if (!response.headersSent) {
          response.writeHead(500, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
        } else response.destroy();
      });
      this.requests.add(operation);
      void operation.finally(() => this.requests.delete(operation));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.config.port, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("ChaosForge could not resolve its listening port.");
    this.server = server;
    this.actualPort = address.port;
    return this.runningHandle();
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = undefined;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await Promise.allSettled([...this.requests]);
    this.scheduler.reset();
  }

  private runningHandle(): RunningChaosForgeServer {
    return {
      port: this.actualPort,
      url: `http://127.0.0.1:${this.actualPort}`,
      getRules: () => this.getRules(),
      upsertRule: (rule) => this.upsertRule(rule),
      removeRule: (id) => this.removeRule(id),
      getTraces: (limit) => this.getTraces(limit),
      stop: () => this.stop()
    };
  }

  private async handleRequest(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const startedAt = Date.now();
    const sequence = ++this.sequence;
    const requestId = `cf_${String(sequence).padStart(4, "0")}`;
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${this.actualPort || this.config.port}`);
    const method = (request.method ?? "GET").toUpperCase();

    if (url.pathname === "/__chaos/status" && method === "GET") {
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify({ port: this.actualPort, targetUrl: this.config.targetUrl ?? null, rules: this.getRules(), recentTraces: this.getTraces(20) }));
      return;
    }

    let action;
    try {
      action = this.engine.resolveAction(request, url.pathname, this.config.rules);
    } catch (error) {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
      return;
    }
    const replayCurl = buildReplayCurl(method, url, action.rule);
    const pre = await this.engine.runPreProxyHook(request, response, url.pathname, action);
    if (pre.handled) {
      this.recordTrace({ requestId, sequence, method, path: url.pathname, appliedChaos: action.rule, matchedRuleConfigId: action.configId, statusCode: response.statusCode, latencyMs: Date.now() - startedAt, outcome: pre.destroyed ? "socket-destroyed" : "chaos-injected", detail: pre.detail ?? "Pre-proxy chaos", replayCurl });
      return;
    }

    const timingDetail = await this.engine.runUpstreamTimingHook(action);
    if (action.rule === "CHAOS-017" && method === "GET") {
      const stale = this.scheduler.getStaleSnapshot(url.pathname);
      if (stale) {
        const delivery = await this.engine.deliverResponse(response, 200, stale.headers, stale.body, { ...action, rule: undefined }, this.limits());
        this.recordTrace({ requestId, sequence, method, path: url.pathname, appliedChaos: "CHAOS-017", matchedRuleConfigId: action.configId, statusCode: delivery.finalStatus, latencyMs: Date.now() - startedAt, outcome: "chaos-injected", detail: "Served stale snapshot", replayCurl });
        return;
      }
    }

    const upstream = this.config.targetUrl ? await this.forward(request, url) : this.mock(request, url.pathname);
    if (method === "GET" && upstream.status >= 200 && upstream.status < 300) {
      this.scheduler.saveStaleSnapshot(url.pathname, upstream.body, upstream.headers, numberParam(action.params.ttlMs, 5000, 1, 300_000));
    }

    const delivery = await this.engine.deliverResponse(response, upstream.status, upstream.headers, upstream.body, action, this.limits());
    this.recordTrace({ requestId, sequence, method, path: url.pathname, appliedChaos: action.rule, matchedRuleConfigId: action.configId, statusCode: delivery.finalStatus, latencyMs: Date.now() - startedAt, outcome: delivery.destroyed ? "socket-destroyed" : action.rule ? "chaos-injected" : this.config.targetUrl ? "passthrough" : "mocked", detail: [pre.detail, timingDetail, delivery.detail].filter(Boolean).join(" | "), replayCurl });
  }

  private limits(): { maxPayloadRepetitions: number; maxNestedJsonDepth: number } {
    return { maxPayloadRepetitions: this.config.maxPayloadRepetitions ?? 1000, maxNestedJsonDepth: this.config.maxNestedJsonDepth ?? 1000 };
  }

  private mock(request: http.IncomingMessage, pathname: string): { status: number; headers: Record<string, string>; body: Buffer } {
    const method = (request.method ?? "GET").toUpperCase();
    const route = (this.config.mockRoutes ?? []).find((candidate) => (candidate.method === "*" || candidate.method.toUpperCase() === method) && candidate.path === pathname);
    if (!route) return { status: 200, headers: { "content-type": "application/json" }, body: Buffer.from(JSON.stringify({ ok: true, path: pathname, source: "chaos-forge" })) };
    return { status: route.status ?? 200, headers: { "content-type": "application/json", ...(route.headers ?? {}) }, body: Buffer.from(typeof route.body === "string" ? route.body : JSON.stringify(route.body)) };
  }

  private async forward(request: http.IncomingMessage, incoming: URL): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
    const target = new URL(`${incoming.pathname}${incoming.search}`, `${this.config.targetUrl}/`);
    const bodyChunks: Buffer[] = [];
    let bodyLength = 0;
    let bodyTooLarge = false;
    const maxRequestBodyBytes = this.config.maxRequestBodyBytes ?? 10_000_000;
    try {
      for await (const chunk of request) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bodyLength += bytes.length;
        if (bodyLength > maxRequestBodyBytes) {
          bodyTooLarge = true;
          bodyChunks.length = 0;
          continue;
        }
        if (!bodyTooLarge) bodyChunks.push(bytes);
      }
    } catch (error) {
      return { status: 400, headers: { "content-type": "application/json" }, body: Buffer.from(JSON.stringify({ error: "Client request stream failed", message: error instanceof Error ? error.message : String(error) })) };
    }
    if (bodyTooLarge) return { status: 413, headers: { "content-type": "application/json" }, body: Buffer.from(JSON.stringify({ error: "Request body too large", maxRequestBodyBytes })) };
    const requestBody = Buffer.concat(bodyChunks);
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(request.headers)) {
      if (value === undefined || name.startsWith("x-chaos-") || name === "host" || ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "upgrade"].includes(name)) continue;
      headers[name] = Array.isArray(value) ? value.join(", ") : value;
    }
    headers.host = target.host;
    const transport = target.protocol === "https:" ? https : http;
    const timeoutMs = this.config.upstreamTimeoutMs ?? 30_000;
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result: { status: number; headers: Record<string, string>; body: Buffer }): void => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      const upstreamRequest = transport.request(target, { method: request.method, headers, timeout: timeoutMs }, (upstreamResponse) => {
        const chunks: Buffer[] = [];
        upstreamResponse.on("data", (chunk: Buffer | string) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        upstreamResponse.on("error", (error) => finish({ status: 502, headers: { "content-type": "application/json" }, body: Buffer.from(JSON.stringify({ error: "Upstream response failed", message: error.message })) }));
        upstreamResponse.on("aborted", () => finish({ status: 502, headers: { "content-type": "application/json" }, body: Buffer.from(JSON.stringify({ error: "Upstream response aborted" })) }));
        upstreamResponse.on("end", () => finish({ status: upstreamResponse.statusCode ?? 502, headers: responseHeaders(upstreamResponse.headers), body: Buffer.concat(chunks) }));
      });
      upstreamRequest.on("timeout", () => {
        upstreamRequest.destroy();
        finish({ status: 504, headers: { "content-type": "application/json" }, body: Buffer.from(JSON.stringify({ error: "Upstream timeout", timeoutMs })) });
      });
      upstreamRequest.on("error", (error) => finish({ status: 502, headers: { "content-type": "application/json" }, body: Buffer.from(JSON.stringify({ error: "Upstream unreachable", message: error.message })) }));
      if (requestBody.length > 0) upstreamRequest.write(requestBody);
      upstreamRequest.end();
    });
  }

  private recordTrace(event: Omit<ChaosTraceEvent, "timestamp">): void {
    const trace: ChaosTraceEvent = { ...event, timestamp: new Date().toISOString() };
    this.traces.push(trace);
    if (this.traces.length > 1000) this.traces.shift();
    if (this.config.traceFile) fs.appendFileSync(this.config.traceFile, `${JSON.stringify(trace)}\n`, "utf8");
  }
}

function responseHeaders(headers: http.IncomingHttpHeaders): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) if (value !== undefined) result[name] = Array.isArray(value) ? value.join(", ") : value;
  return result;
}

function cloneRule(rule: ChaosRuleConfig): ChaosRuleConfig {
  return { ...rule, trigger: { ...rule.trigger }, params: rule.params ? { ...rule.params } : undefined };
}

function numberParam(value: unknown, fallback: number, minimum: number, maximum: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum ? value : fallback;
}

function buildReplayCurl(method: string, url: URL, rule?: string): string {
  const header = rule ? ` -H "X-Chaos-Rule: ${rule}"` : "";
  return `curl -i -X ${method}${header} "${url.toString()}"`;
}
