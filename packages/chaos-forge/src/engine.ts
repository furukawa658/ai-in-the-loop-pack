import type http from "node:http";
import type { ChaosRuleConfig, ChaosRuleId } from "./types.ts";
import { DeterministicScheduler } from "./scheduler.ts";

export interface ResolvedChaosAction {
  rule?: ChaosRuleId;
  configId?: string;
  params: Record<string, unknown>;
}

export interface HookResult {
  handled: boolean;
  destroyed?: boolean;
  detail?: string;
}

export interface DeliveryResult {
  finalStatus: number;
  destroyed: boolean;
  detail: string;
}

export class ChaosForgeEngine {
  private readonly scheduler: DeterministicScheduler;

  constructor(scheduler = new DeterministicScheduler()) {
    this.scheduler = scheduler;
  }

  resolveAction(request: http.IncomingMessage, pathname: string, rules: ChaosRuleConfig[], nowMs = Date.now()): ResolvedChaosAction {
    const method = (request.method ?? "GET").toUpperCase();
    const headerRule = request.headers["x-chaos-rule"];
    const headerLatency = request.headers["x-chaos-latency"];
    const headerMask = request.headers["x-chaos-fail-pattern"];
    const headerCutAt = request.headers["x-chaos-cut-at"];

    if (headerRule) {
      const ruleValue = Array.isArray(headerRule) ? headerRule[0] : headerRule;
      if (!/^CHAOS-0(?:0[1-9]|1[0-9]|2[0-4])$/.test(ruleValue ?? "")) throw new Error(`Unsupported X-Chaos-Rule: ${ruleValue}`);
      const params: Record<string, unknown> = {};
      if (headerLatency !== undefined) params.latencyMs = Number(Array.isArray(headerLatency) ? headerLatency[0] : headerLatency);
      if (headerCutAt !== undefined) params.cutAtRatio = Number(Array.isArray(headerCutAt) ? headerCutAt[0] : headerCutAt);
      if (headerMask !== undefined) {
        const pattern = String(Array.isArray(headerMask) ? headerMask[0] : headerMask).split(",").map((value) => value.trim() === "1" ? 1 : 0) as Array<0 | 1>;
        const key = `header:${method}:${pathname}:${ruleValue}`;
        const sequence = this.scheduler.nextSequence(key);
        params._sequence = sequence;
        if (!this.scheduler.shouldFire(key, sequence, { type: "mask", pattern }, nowMs)) return { params: {} };
      }
      return { rule: ruleValue as ChaosRuleId, configId: "header-override", params };
    }

    if (headerLatency !== undefined) {
      return { rule: "CHAOS-007", configId: "header-latency", params: { fixedMs: Number(Array.isArray(headerLatency) ? headerLatency[0] : headerLatency), _sequence: 1 } };
    }

    for (const config of rules) {
      if (!config.enabled || (config.method && config.method !== "*" && config.method.toUpperCase() !== method) || (config.pathPattern && !matchPath(pathname, config.pathPattern))) continue;
      const key = `${config.id}:${method}:${pathname}`;
      const sequence = this.scheduler.nextSequence(key);
      if (this.scheduler.shouldFire(key, sequence, config.trigger, nowMs)) {
        return { rule: config.rule, configId: config.id, params: { ...(config.params ?? {}), _sequence: sequence } };
      }
    }
    return { params: {} };
  }

  async runPreProxyHook(request: http.IncomingMessage, response: http.ServerResponse, pathname: string, action: ResolvedChaosAction): Promise<HookResult> {
    const sequence = sequenceOf(action);
    switch (action.rule) {
      case "CHAOS-001": {
        const statuses = finiteNumbers(action.params.statuses, [503, 429, 502, 504], 400, 599);
        const status = statuses[(sequence - 1) % statuses.length] ?? 503;
        const headers: Record<string, string> = { "content-type": "application/json" };
        if (status === 429 || status === 503) headers["retry-after"] = "2";
        sendJson(response, status, { error: "ChaosForge status storm", rule: action.rule, status }, headers);
        return { handled: true, detail: `Injected HTTP ${status}` };
      }
      case "CHAOS-002": {
        const values = ["2", "Wed, 21 Oct 2015 07:28:00 GMT", "0", "-5"];
        const retryAfter = values[(sequence - 1) % values.length] ?? values[0]!;
        sendJson(response, 429, { error: "Rate limited", retryAfter }, { "content-type": "application/json", "retry-after": retryAfter });
        return { handled: true, detail: `Injected Retry-After ${retryAfter}` };
      }
      case "CHAOS-003": {
        const status = [301, 302, 307, 308][(sequence - 1) % 4] ?? 301;
        const location = typeof action.params.location === "string" ? action.params.location : pathname;
        response.writeHead(status, { location });
        response.end();
        return { handled: true, detail: `Injected ${status} redirect to ${location}` };
      }
      case "CHAOS-008":
        await sleep(finiteNumber(action.params.stallMs, 3000, 0, 60_000));
        return { handled: false, detail: `Stalled TTFB for ${action.params.stallMs ?? 3000}ms` };
      case "CHAOS-012":
        request.socket.destroy();
        return { handled: true, destroyed: true, detail: "Reset connection during request delivery" };
      case "CHAOS-015": {
        if (this.scheduler.shouldRejectAuth(finiteNumber(action.params.burstSize, 3, 1, 100))) {
          sendJson(response, 401, { error: "token_expired", rule: action.rule }, { "www-authenticate": 'Bearer error="invalid_token"' });
          return { handled: true, detail: "Injected authentication expiry" };
        }
        return { handled: false };
      }
      case "CHAOS-016": {
        const key = String(request.headers["idempotency-key"] ?? `${request.method ?? "GET"}:${pathname}`);
        if (this.scheduler.checkAndRecordIdempotency(key)) {
          sendJson(response, 409, { error: "Duplicate request", key });
          return { handled: true, detail: `Rejected duplicate idempotency key ${key}` };
        }
        return { handled: false };
      }
      case "CHAOS-021":
        if (request.method === "OPTIONS") {
          response.writeHead(403, { "content-type": "text/plain" });
          response.end("CORS preflight blocked by ChaosForge");
          return { handled: true, detail: "Blocked CORS preflight" };
        }
        return { handled: false };
      default:
        return { handled: false };
    }
  }

  async runUpstreamTimingHook(action: ResolvedChaosAction): Promise<string | undefined> {
    if (action.rule === "CHAOS-006") {
      const delay = this.scheduler.raceLatency(sequenceOf(action), finiteNumber(action.params.slowMs, 1800, 0, 300_000), finiteNumber(action.params.fastMs, 5, 0, 300_000));
      await sleep(delay);
      return `Race latency ${delay}ms`;
    }
    if (action.rule === "CHAOS-007") {
      const delay = action.params.fixedMs !== undefined
        ? finiteNumber(action.params.fixedMs, 0, 0, 300_000)
        : this.scheduler.sawtoothLatency(sequenceOf(action), finiteNumber(action.params.minMs, 50, 0, 300_000), finiteNumber(action.params.spikeMs, 2500, 0, 300_000), finiteNumber(action.params.period, 4, 2, 20));
      await sleep(delay);
      return `Injected latency ${delay}ms`;
    }
    return undefined;
  }

  async deliverResponse(response: http.ServerResponse, statusCode: number, rawHeaders: Record<string, string>, rawBody: Buffer, action: ResolvedChaosAction, limits: { maxPayloadRepetitions: number; maxNestedJsonDepth: number }): Promise<DeliveryResult> {
    let status = statusCode;
    const headers = sanitizeHeaders(rawHeaders);
    let body = rawBody;
    let detail = "Delivered normally";

    switch (action.rule) {
      case "CHAOS-004": {
        status = 200;
        const mode = String(action.params.mode ?? "html_error");
        if (mode === "empty") body = Buffer.alloc(0);
        else if (mode === "error_json") body = Buffer.from(JSON.stringify({ ok: false, error: "Failure masked by 200" }));
        else { body = Buffer.from("<html><body><h1>502 Bad Gateway</h1></body></html>"); headers["content-type"] = "text/html; charset=utf-8"; }
        if (mode === "empty") delete headers["content-type"];
        if (mode === "error_json") headers["content-type"] = "application/json";
        detail = `Injected false success (${mode})`;
        break;
      }
      case "CHAOS-005": {
        const statuses = finiteNumbers(action.params.statuses, [204, 202, 408, 409, 413, 422], 100, 599);
        status = statuses[(sequenceOf(action) - 1) % statuses.length] ?? 204;
        if (status === 204) body = Buffer.alloc(0);
        detail = `Injected HTTP ${status}`;
        break;
      }
      case "CHAOS-010": {
        const offsetSeconds = finiteNumber(action.params.offsetSeconds, -86400, -172800, 172800);
        headers.date = new Date(Date.now() + offsetSeconds * 1000).toUTCString();
        detail = `Applied ${offsetSeconds}s clock skew`;
        break;
      }
      case "CHAOS-018": {
        body = driftPagination(body);
        detail = "Duplicated the first item and dropped the second item";
        break;
      }
      case "CHAOS-019":
        headers["content-type"] = String(action.params.contentType ?? "text/plain; charset=Shift_JIS");
        detail = `Spoofed Content-Type ${headers["content-type"]}`;
        break;
      case "CHAOS-020":
        headers["content-encoding"] = "gzip";
        detail = "Declared gzip without compressing the body";
        break;
      case "CHAOS-021":
        delete headers["access-control-allow-origin"];
        detail = "Removed Access-Control-Allow-Origin";
        break;
      case "CHAOS-022": {
        const cookieBytes = Math.trunc(finiteNumber(action.params.cookieBytes, 4096, 1, 32_768));
        headers["cache-control"] = "public, max-age=31536000, immutable";
        headers["set-cookie"] = `chaos_bloat=${"x".repeat(cookieBytes)}; Path=/`;
        detail = "Injected immutable cache and oversized cookie";
        break;
      }
      case "CHAOS-023": {
        const requested = Math.trunc(finiteNumber(action.params.repeat, 500, 1, 10_000));
        const repeat = Math.min(requested, limits.maxPayloadRepetitions);
        body = bloatPayload(body, repeat);
        detail = `Repeated payload ${repeat} times`;
        break;
      }
      case "CHAOS-024": {
        const requestedDepth = Math.trunc(finiteNumber(action.params.depth, 300, 1, 2000));
        const depth = Math.min(requestedDepth, limits.maxNestedJsonDepth);
        let value: unknown = { leaf: "chaos" };
        for (let index = 0; index < depth; index += 1) value = { nested: value };
        body = Buffer.from(JSON.stringify(value));
        headers["content-type"] = "application/json";
        detail = `Generated nested JSON depth ${depth}`;
        break;
      }
    }

    delete headers["transfer-encoding"];
    if (action.rule !== "CHAOS-020") headers["content-length"] = String(body.length);
    else delete headers["content-length"];

    if (action.rule === "CHAOS-011") {
      const ratio = finiteNumber(action.params.cutAtRatio, 0.6, 0.1, 0.95);
      const cutLength = Math.max(1, Math.floor(body.length * ratio));
      response.writeHead(status, headers);
      response.write(body.subarray(0, cutLength));
      await sleep(20);
      response.socket?.destroy();
      return { finalStatus: status, destroyed: true, detail: `Truncated response at ${cutLength}/${body.length} bytes` };
    }
    if (action.rule === "CHAOS-013") {
      delete headers["content-length"];
      headers["transfer-encoding"] = "chunked";
      response.writeHead(status, headers);
      response.write(body.subarray(0, Math.max(1, Math.floor(body.length / 2))));
      await sleep(30);
      response.socket?.destroy();
      return { finalStatus: status, destroyed: true, detail: "Closed chunked response without a terminal chunk" };
    }
    if (action.rule === "CHAOS-014") {
      delete headers["content-length"];
      headers["content-type"] = "text/event-stream";
      response.writeHead(200, headers);
      const event = `id: 1\ndata: ${body.toString("utf8").slice(0, 120)}\n\n`;
      response.write(event);
      await sleep(20);
      response.write(event);
      await sleep(20);
      response.socket?.destroy();
      return { finalStatus: 200, destroyed: true, detail: "Duplicated an SSE event and disconnected" };
    }
    if (action.rule === "CHAOS-009") {
      const chunkBytes = Math.trunc(finiteNumber(action.params.chunkBytes, 2, 1, 16_384));
      const intervalMs = finiteNumber(action.params.intervalMs, 100, 1, 60_000);
      delete headers["content-length"];
      response.writeHead(status, headers);
      for (let offset = 0; offset < body.length; offset += chunkBytes) {
        if (response.destroyed) break;
        response.write(body.subarray(offset, offset + chunkBytes));
        await sleep(intervalMs);
      }
      if (!response.destroyed) response.end();
      return { finalStatus: status, destroyed: false, detail: `Dripped body in ${chunkBytes}-byte chunks every ${intervalMs}ms` };
    }

    response.writeHead(status, headers);
    response.end(body);
    return { finalStatus: status, destroyed: false, detail };
  }
}

function matchPath(pathname: string, pattern: string): boolean {
  if (pattern === "*" || pattern === "/*") return true;
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
  return new RegExp(`^${escaped}$`).test(pathname);
}

function sequenceOf(action: ResolvedChaosAction): number {
  return typeof action.params._sequence === "number" ? action.params._sequence : 1;
}

function finiteNumber(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const parsed = typeof value === "number" ? value : fallback;
  if (!Number.isFinite(parsed) || parsed < minimum || parsed > maximum) throw new Error(`Chaos parameter must be between ${minimum} and ${maximum}.`);
  return parsed;
}

function finiteNumbers(value: unknown, fallback: number[], minimum: number, maximum: number): number[] {
  if (!Array.isArray(value)) return fallback;
  const parsed = value.map((item) => finiteNumber(item, fallback[0] ?? 0, minimum, maximum));
  if (parsed.length === 0) throw new Error("Chaos parameter array must not be empty.");
  return parsed.map(Math.trunc);
}

function sendJson(response: http.ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}): void {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(status, { "content-length": String(body.length), "content-type": "application/json", ...headers });
  response.end(body);
}

function sanitizeHeaders(rawHeaders: Record<string, string>): Record<string, string> {
  const headers = { ...rawHeaders };
  for (const name of ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "upgrade"]) delete headers[name];
  return headers;
}

function driftPagination(body: Buffer): Buffer {
  try {
    const parsed = JSON.parse(body.toString("utf8")) as unknown;
    const items = Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object" && Array.isArray((parsed as { items?: unknown }).items) ? (parsed as { items: unknown[] }).items : undefined;
    if (!items || items.length < 2) return body;
    items.splice(0, 2, items[0], items[0]);
    return Buffer.from(JSON.stringify(Array.isArray(parsed) ? items : { ...(parsed as Record<string, unknown>), items }));
  } catch {
    return body;
  }
}

function bloatPayload(body: Buffer, repeat: number): Buffer {
  try {
    const parsed = JSON.parse(body.toString("utf8")) as unknown;
    return Buffer.from(JSON.stringify(Array.from({ length: repeat }, (_, index) => ({ chaosIndex: index, data: parsed }))));
  } catch {
    return Buffer.concat(Array.from({ length: repeat }, () => body));
  }
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
