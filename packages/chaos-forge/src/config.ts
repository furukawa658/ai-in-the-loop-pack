import path from "node:path";
import type { ChaosForgeConfig, ChaosRuleConfig, ChaosRuleId, DeterministicTrigger, MockRouteConfig } from "./types.ts";

const RULE_IDS = new Set<ChaosRuleId>(Array.from({ length: 24 }, (_, index) => `CHAOS-${String(index + 1).padStart(3, "0")}` as ChaosRuleId));

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object.`);
  return value as Record<string, unknown>;
}

function number(value: unknown, label: string, fallback?: number): number {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${label} must be a finite number.`);
  return value;
}

function trigger(value: unknown, label: string): DeterministicTrigger {
  const source = object(value, label);
  switch (source.type) {
    case "always":
      return { type: "always" };
    case "rate": {
      const ratio = number(source.ratio, `${label}.ratio`);
      if (ratio < 0 || ratio > 1) throw new Error(`${label}.ratio must be between 0 and 1.`);
      return { type: "rate", ratio };
    }
    case "mask":
      if (!Array.isArray(source.pattern) || source.pattern.length === 0 || source.pattern.some((item) => item !== 0 && item !== 1)) throw new Error(`${label}.pattern must contain at least one 0 or 1.`);
      return { type: "mask", pattern: source.pattern as Array<0 | 1> };
    case "every": {
      const n = Math.trunc(number(source.n, `${label}.n`));
      const offset = source.offset === undefined ? undefined : Math.trunc(number(source.offset, `${label}.offset`));
      if (n <= 0) throw new Error(`${label}.n must be positive.`);
      return offset === undefined ? { type: "every", n } : { type: "every", n, offset };
    }
    case "burst": {
      const maxPerSecond = Math.trunc(number(source.maxPerSecond, `${label}.maxPerSecond`));
      if (maxPerSecond < 0) throw new Error(`${label}.maxPerSecond must not be negative.`);
      return { type: "burst", maxPerSecond };
    }
    default:
      throw new Error(`${label}.type is not supported.`);
  }
}

function rule(value: unknown, index: number): ChaosRuleConfig {
  const label = `rules[${index}]`;
  const source = object(value, label);
  if (typeof source.id !== "string" || !source.id.trim()) throw new Error(`${label}.id is required.`);
  if (typeof source.rule !== "string" || !RULE_IDS.has(source.rule as ChaosRuleId)) throw new Error(`${label}.rule must be CHAOS-001 through CHAOS-024.`);
  if (typeof source.enabled !== "boolean") throw new Error(`${label}.enabled must be boolean.`);
  if (source.params !== undefined && (typeof source.params !== "object" || source.params === null || Array.isArray(source.params))) throw new Error(`${label}.params must be an object.`);
  return {
    id: source.id,
    rule: source.rule as ChaosRuleId,
    enabled: source.enabled,
    method: typeof source.method === "string" ? source.method : "*",
    pathPattern: typeof source.pathPattern === "string" ? source.pathPattern : "*",
    trigger: trigger(source.trigger, `${label}.trigger`),
    params: source.params as Record<string, unknown> | undefined
  };
}

function route(value: unknown, index: number): MockRouteConfig {
  const label = `mockRoutes[${index}]`;
  const source = object(value, label);
  if (typeof source.method !== "string" || !source.method.trim()) throw new Error(`${label}.method is required.`);
  if (typeof source.path !== "string" || !source.path.startsWith("/")) throw new Error(`${label}.path must start with '/'.`);
  if (source.headers !== undefined) {
    const headers = object(source.headers, `${label}.headers`);
    if (Object.values(headers).some((item) => typeof item !== "string")) throw new Error(`${label}.headers values must be strings.`);
  }
  return {
    method: source.method,
    path: source.path,
    status: source.status === undefined ? undefined : Math.trunc(number(source.status, `${label}.status`)),
    headers: source.headers as Record<string, string> | undefined,
    body: source.body
  };
}

export function parseChaosForgeConfig(value: unknown): ChaosForgeConfig {
  const source = object(value, "config");
  const port = Math.trunc(number(source.port, "port", 4020));
  if (port < 0 || port > 65535) throw new Error("port must be between 0 and 65535.");
  let targetUrl: string | undefined;
  if (typeof source.targetUrl === "string" && source.targetUrl.trim()) {
    const parsed = new URL(source.targetUrl);
    if (!['http:', 'https:'].includes(parsed.protocol) || !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(parsed.hostname) || parsed.username || parsed.password) {
      throw new Error("targetUrl must be an HTTP(S) loopback URL without credentials.");
    }
    targetUrl = parsed.toString().replace(/\/$/, "");
  } else if (source.targetUrl !== undefined && source.targetUrl !== "") {
    throw new Error("targetUrl must be a string.");
  }
  if (!Array.isArray(source.rules) && source.rules !== undefined) throw new Error("rules must be an array.");
  if (!Array.isArray(source.mockRoutes) && source.mockRoutes !== undefined) throw new Error("mockRoutes must be an array.");
  const maxPayloadRepetitions = Math.trunc(number(source.maxPayloadRepetitions, "maxPayloadRepetitions", 1000));
  const maxNestedJsonDepth = Math.trunc(number(source.maxNestedJsonDepth, "maxNestedJsonDepth", 1000));
  const maxRequestBodyBytes = Math.trunc(number(source.maxRequestBodyBytes, "maxRequestBodyBytes", 10_000_000));
  const upstreamTimeoutMs = Math.trunc(number(source.upstreamTimeoutMs, "upstreamTimeoutMs", 30_000));
  if (maxPayloadRepetitions < 1 || maxPayloadRepetitions > 10000) throw new Error("maxPayloadRepetitions must be between 1 and 10000.");
  if (maxNestedJsonDepth < 1 || maxNestedJsonDepth > 2000) throw new Error("maxNestedJsonDepth must be between 1 and 2000.");
  if (maxRequestBodyBytes < 1024 || maxRequestBodyBytes > 100_000_000) throw new Error("maxRequestBodyBytes must be between 1024 and 100000000.");
  if (upstreamTimeoutMs < 1 || upstreamTimeoutMs > 300_000) throw new Error("upstreamTimeoutMs must be between 1 and 300000.");
  const rules = (source.rules ?? []) as unknown[];
  const mockRoutes = source.mockRoutes as unknown[] | undefined;
  return {
    port,
    targetUrl,
    profile: typeof source.profile === "string" ? source.profile : undefined,
    rules: rules.map(rule),
    mockRoutes: mockRoutes?.map(route),
    traceFile: typeof source.traceFile === "string" && source.traceFile ? source.traceFile : undefined,
    maxPayloadRepetitions,
    maxNestedJsonDepth,
    maxRequestBodyBytes,
    upstreamTimeoutMs
  };
}

export function resolveWorkspaceConfigPath(workspaceRoot: string, configuredPath: string): string {
  if (path.isAbsolute(configuredPath)) throw new Error("chaosForge.configPath must be workspace-relative.");
  const fullPath = path.resolve(workspaceRoot, configuredPath);
  const relative = path.relative(path.resolve(workspaceRoot), fullPath);
  if (relative.startsWith(`..${path.sep}`) || relative === ".." || path.isAbsolute(relative)) throw new Error("chaosForge.configPath must stay inside the workspace.");
  return fullPath;
}
