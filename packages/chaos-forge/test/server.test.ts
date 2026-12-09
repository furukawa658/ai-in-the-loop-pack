import { afterEach, describe, expect, it } from "vitest";
import http from "node:http";
import path from "node:path";
import { parseChaosForgeConfig, resolveWorkspaceConfigPath } from "../src/config.ts";
import { ChaosForgeServer, type RunningChaosForgeServer } from "../src/server.ts";

const running: Array<RunningChaosForgeServer | http.Server> = [];

afterEach(async () => {
  while (running.length > 0) {
    const server = running.pop();
    if (!server) continue;
    if (server instanceof ChaosForgeServer || "getRules" in server) await (server as RunningChaosForgeServer).stop();
    else {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
});

async function standalone(rules: unknown[] = [], routes: unknown[] = [{ method: "GET", path: "/data", body: { ok: true } }]): Promise<RunningChaosForgeServer> {
  const config = parseChaosForgeConfig({ port: 0, rules, mockRoutes: routes, maxPayloadRepetitions: 100, maxNestedJsonDepth: 500 });
  const server = new ChaosForgeServer(config);
  const handle = await server.start();
  running.push(handle);
  return handle;
}

async function rawRequest(url: string, options: http.RequestOptions = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const request = http.request(url, options, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }));
      response.on("aborted", () => reject(new Error("response aborted")));
      response.on("error", reject);
    });
    request.on("error", reject);
    request.end();
  });
}

function rule(id: string, ruleId: string, params: Record<string, unknown> = {}, trigger: Record<string, unknown> = { type: "always" }) {
  return { id, rule: ruleId, enabled: true, method: "*", pathPattern: "*", trigger, params };
}

describe("configuration and request control", () => {
  it("rejects remote targets and unsupported rules", () => {
    expect(() => parseChaosForgeConfig({ targetUrl: "https://example.com", rules: [] })).toThrow(/loopback/);
    expect(() => parseChaosForgeConfig({ rules: [{ id: "bad", rule: "CHAOS-999", enabled: true, trigger: { type: "always" } }] })).toThrow(/CHAOS-001/);
  });

  it("rejects unknown header rules before forwarding", async () => {
    const server = await standalone();
    const response = await fetch(`${server.url}/data`, { headers: { "X-Chaos-Rule": "CHAOS-999" } });
    expect(response.status).toBe(400);
  });

  it("rejects configuration paths outside the workspace", () => {
    const root = path.resolve("C:/workspace");
    expect(resolveWorkspaceConfigPath(root, "chaos-forge.json")).toBe(path.join(root, "chaos-forge.json"));
    expect(() => resolveWorkspaceConfigPath(root, "../secret.json")).toThrow(/inside the workspace/);
    expect(() => resolveWorkspaceConfigPath(root, path.resolve(root, "../secret.json"))).toThrow(/workspace-relative/);
  });

  it("returns 504 when an upstream connection times out", async () => {
    const upstream = http.createServer(() => undefined);
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    running.push(upstream);
    const address = upstream.address();
    if (!address || typeof address === "string") throw new Error("No upstream port");
    const chaos = new ChaosForgeServer(parseChaosForgeConfig({ port: 0, targetUrl: `http://127.0.0.1:${address.port}`, upstreamTimeoutMs: 20, rules: [] }));
    const handle = await chaos.start();
    running.push(handle);

    const response = await fetch(`${handle.url}/timeout`);
    expect(response.status).toBe(504);
    expect(await response.json()).toEqual(expect.objectContaining({ error: "Upstream timeout" }));
  });

  it("returns 413 before forwarding an oversized request body", async () => {
    let upstreamRequests = 0;
    const upstream = http.createServer((_request, response) => { upstreamRequests += 1; response.end("forwarded"); });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    running.push(upstream);
    const address = upstream.address();
    if (!address || typeof address === "string") throw new Error("No upstream port");
    const chaos = new ChaosForgeServer(parseChaosForgeConfig({ port: 0, targetUrl: `http://127.0.0.1:${address.port}`, maxRequestBodyBytes: 1024, rules: [] }));
    const handle = await chaos.start();
    running.push(handle);

    const response = await fetch(`${handle.url}/upload`, { method: "POST", body: "x".repeat(1025) });
    expect(response.status).toBe(413);
    expect(upstreamRequests).toBe(0);
  });
});

describe("CHAOS-001 through CHAOS-010", () => {
  it("CHAOS-001 emits deterministic status storms from a mask", async () => {
    const server = await standalone();
    const statuses: number[] = [];
    for (let index = 0; index < 4; index += 1) {
      const response = await fetch(`${server.url}/data`, { headers: { "X-Chaos-Rule": "CHAOS-001", "X-Chaos-Fail-Pattern": "1,0,1,0" } });
      statuses.push(response.status);
    }
    expect(statuses).toEqual([503, 200, 502, 200]);
  });

  it("CHAOS-002 cycles fixed Retry-After traps", async () => {
    const server = await standalone([rule("retry", "CHAOS-002")]);
    const values = [];
    for (let index = 0; index < 4; index += 1) values.push((await fetch(`${server.url}/data`)).headers.get("retry-after"));
    expect(values).toEqual(["2", "Wed, 21 Oct 2015 07:28:00 GMT", "0", "-5"]);
  });

  it("CHAOS-003 emits redirect statuses in order", async () => {
    const server = await standalone([rule("redirect", "CHAOS-003")]);
    const statuses = [];
    for (let index = 0; index < 4; index += 1) statuses.push((await fetch(`${server.url}/data`, { redirect: "manual" })).status);
    expect(statuses).toEqual([301, 302, 307, 308]);
  });

  it("CHAOS-004 masks a response as a false 200 OK", async () => {
    const server = await standalone([rule("false-success", "CHAOS-004", { mode: "html_error" })]);
    const response = await fetch(`${server.url}/data`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(await response.text()).toContain("502 Bad Gateway");
  });

  it("CHAOS-005 cycles status edge cases", async () => {
    const server = await standalone([rule("status-edge", "CHAOS-005")]);
    const statuses = [];
    for (let index = 0; index < 6; index += 1) statuses.push((await fetch(`${server.url}/data`)).status);
    expect(statuses).toEqual([204, 202, 408, 409, 413, 422]);
  });

  it("CHAOS-006 finishes an even request before the odd request", async () => {
    const server = await standalone([rule("race", "CHAOS-006", { slowMs: 80, fastMs: 2 })]);
    const completed: number[] = [];
    const first = fetch(`${server.url}/data`).then(() => completed.push(1));
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = fetch(`${server.url}/data`).then(() => completed.push(2));
    await Promise.all([first, second]);
    expect(completed).toEqual([2, 1]);
  });

  it("CHAOS-007 injects a fixed latency", async () => {
    const server = await standalone([rule("latency", "CHAOS-007", { fixedMs: 45 })]);
    const started = performance.now();
    await fetch(`${server.url}/data`);
    expect(performance.now() - started).toBeGreaterThanOrEqual(40);
  });

  it("CHAOS-008 delays time to first byte", async () => {
    const server = await standalone([rule("ttfb", "CHAOS-008", { stallMs: 45 })]);
    const started = performance.now();
    await fetch(`${server.url}/data`);
    expect(performance.now() - started).toBeGreaterThanOrEqual(40);
  });

  it("CHAOS-009 emits the body as a deterministic slow drip", async () => {
    const server = await standalone([rule("drip", "CHAOS-009", { chunkBytes: 1, intervalMs: 3 })]);
    const started = performance.now();
    const response = await fetch(`${server.url}/data`);
    expect(await response.json()).toEqual({ ok: true });
    expect(performance.now() - started).toBeGreaterThanOrEqual(30);
  });

  it("CHAOS-010 shifts the Date header", async () => {
    const server = await standalone([rule("clock", "CHAOS-010", { offsetSeconds: -86400 })]);
    const response = await rawRequest(`${server.url}/data`);
    const shifted = new Date(response.headers.date ?? "").getTime();
    expect(Date.now() - shifted).toBeGreaterThan(86_000_000);
  });
});

describe("CHAOS-011 through CHAOS-018", () => {
  it("CHAOS-011 truncates JSON at the configured ratio", async () => {
    const server = await standalone([], [{ method: "GET", path: "/data", body: { text: "abcdefghijklmnopqrstuvwxyz" } }]);
    await expect(fetch(`${server.url}/data`, { headers: { "X-Chaos-Rule": "CHAOS-011", "X-Chaos-Cut-At": "0.4" } }).then((response) => response.text())).rejects.toThrow();
  });

  it("CHAOS-012 resets a request socket", async () => {
    const server = await standalone();
    await expect(new Promise<void>((resolve, reject) => {
      const request = http.request(`${server.url}/upload`, { method: "POST", headers: { "X-Chaos-Rule": "CHAOS-012", "content-length": "100" } });
      request.on("response", () => resolve());
      request.on("error", reject);
      request.write("partial");
      request.end();
    })).rejects.toThrow();
  });

  it("CHAOS-013 closes chunked output without a terminator", async () => {
    const server = await standalone();
    await expect(rawRequest(`${server.url}/data`, { headers: { "X-Chaos-Rule": "CHAOS-013" } })).rejects.toThrow(/aborted|socket|closed/i);
  });

  it("CHAOS-014 duplicates an SSE event before disconnecting", async () => {
    const server = await standalone();
    const response = await httpChunks(`${server.url}/data`, { "X-Chaos-Rule": "CHAOS-014" });
    expect(response.headers["content-type"]).toBe("text/event-stream");
    expect((response.body.match(/id: 1/g) ?? [])).toHaveLength(2);
    expect(response.aborted).toBe(true);
  });

  it("CHAOS-015 rejects a deterministic auth burst then succeeds", async () => {
    const server = await standalone([rule("auth", "CHAOS-015", { burstSize: 3 })]);
    const statuses = [];
    for (let index = 0; index < 4; index += 1) statuses.push((await fetch(`${server.url}/data`)).status);
    expect(statuses).toEqual([401, 401, 401, 200]);
  });

  it("CHAOS-016 accepts an idempotency key once then conflicts", async () => {
    const server = await standalone([rule("duplicate", "CHAOS-016")]);
    const first = await fetch(`${server.url}/data`, { headers: { "Idempotency-Key": "payment-1" } });
    const second = await fetch(`${server.url}/data`, { headers: { "Idempotency-Key": "payment-1" } });
    expect([first.status, second.status]).toEqual([200, 409]);
  });

  it("CHAOS-017 serves the pre-write snapshot", async () => {
    let version = 1;
    const upstream = http.createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ version }));
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    running.push(upstream);
    const address = upstream.address();
    if (!address || typeof address === "string") throw new Error("No upstream port");
    const config = parseChaosForgeConfig({ port: 0, targetUrl: `http://127.0.0.1:${address.port}`, rules: [rule("stale", "CHAOS-017", { ttlMs: 1000 })] });
    const chaos = new ChaosForgeServer(config);
    const handle = await chaos.start();
    running.push(handle);
    expect(await (await fetch(`${handle.url}/version`)).json()).toEqual({ version: 1 });
    version = 2;
    expect(await (await fetch(`${handle.url}/version`)).json()).toEqual({ version: 1 });
  });

  it("CHAOS-018 duplicates one pagination item and drops the next", async () => {
    const server = await standalone([rule("pagination", "CHAOS-018")], [{ method: "GET", path: "/data", body: { items: [1, 2, 3], total: 3 } }]);
    expect(await (await fetch(`${server.url}/data`)).json()).toEqual({ items: [1, 1, 3], total: 3 });
  });
});

describe("CHAOS-019 through CHAOS-024", () => {
  it("CHAOS-019 spoofs Content-Type", async () => {
    const server = await standalone([rule("content-type", "CHAOS-019")]);
    expect((await rawRequest(`${server.url}/data`)).headers["content-type"]).toBe("text/plain; charset=Shift_JIS");
  });

  it("CHAOS-020 declares gzip without encoding", async () => {
    const server = await standalone([rule("compression", "CHAOS-020")]);
    const response = await rawRequest(`${server.url}/data`);
    expect(response.headers["content-encoding"]).toBe("gzip");
    expect(response.body.toString("utf8")).toContain('"ok":true');
  });

  it("CHAOS-021 blocks preflight and strips CORS on normal requests", async () => {
    const server = await standalone([rule("cors", "CHAOS-021")], [{ method: "*", path: "/data", headers: { "access-control-allow-origin": "*" }, body: { ok: true } }]);
    const preflight = await fetch(`${server.url}/data`, { method: "OPTIONS" });
    const normal = await rawRequest(`${server.url}/data`);
    expect(preflight.status).toBe(403);
    expect(normal.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("CHAOS-022 poisons cache and expands Set-Cookie", async () => {
    const server = await standalone([rule("cache", "CHAOS-022", { cookieBytes: 128 })]);
    const response = await rawRequest(`${server.url}/data`);
    expect(response.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(response.headers["set-cookie"]?.[0]).toHaveLength(148);
  });

  it("CHAOS-023 bloats a payload only to the configured cap", async () => {
    const server = await standalone([rule("bloat", "CHAOS-023", { repeat: 500 })]);
    const body = await (await fetch(`${server.url}/data`)).json() as unknown[];
    expect(body).toHaveLength(100);
  });

  it("CHAOS-024 generates bounded deeply nested JSON", async () => {
    const server = await standalone([rule("nested", "CHAOS-024", { depth: 2000 })]);
    const text = await (await fetch(`${server.url}/data`)).text();
    expect((text.match(/"nested"/g) ?? [])).toHaveLength(500);
  });
});

async function httpChunks(url: string, headers: http.OutgoingHttpHeaders): Promise<{ headers: http.IncomingHttpHeaders; body: string; aborted: boolean }> {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { headers }, (response) => {
      let body = "";
      let aborted = false;
      response.on("data", (chunk) => { body += chunk.toString("utf8"); });
      response.on("aborted", () => { aborted = true; resolve({ headers: response.headers, body, aborted }); });
      response.on("end", () => resolve({ headers: response.headers, body, aborted }));
      response.on("error", reject);
    });
    request.on("error", reject);
  });
}
