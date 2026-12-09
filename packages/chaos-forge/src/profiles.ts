import type { ChaosRuleConfig } from "./types.ts";

export const BUILTIN_PROFILES: Readonly<Record<string, ReadonlyArray<ChaosRuleConfig>>> = {
  passthrough: [],
  "race-and-flaky": [
    { id: "race", rule: "CHAOS-006", enabled: true, method: "GET", pathPattern: "*", trigger: { type: "always" }, params: { slowMs: 1500, fastMs: 5 } },
    { id: "status-storm", rule: "CHAOS-001", enabled: true, method: "*", pathPattern: "*", trigger: { type: "rate", ratio: 0.25 }, params: { statuses: [503, 429, 502] } }
  ],
  "network-hell": [
    { id: "slow-drip", rule: "CHAOS-009", enabled: true, method: "GET", pathPattern: "*", trigger: { type: "every", n: 3 }, params: { chunkBytes: 2, intervalMs: 120 } },
    { id: "half-close", rule: "CHAOS-011", enabled: true, method: "*", pathPattern: "*", trigger: { type: "every", n: 4 }, params: { cutAtRatio: 0.6 } },
    { id: "ttfb", rule: "CHAOS-008", enabled: true, method: "*", pathPattern: "*", trigger: { type: "every", n: 5 }, params: { stallMs: 3000 } }
  ],
  "protocol-traps": [
    { id: "false-success", rule: "CHAOS-004", enabled: true, method: "*", pathPattern: "*", trigger: { type: "mask", pattern: [0, 1, 0, 0] }, params: { mode: "html_error" } },
    { id: "content-type", rule: "CHAOS-019", enabled: true, method: "*", pathPattern: "*", trigger: { type: "mask", pattern: [0, 0, 1, 0] }, params: { contentType: "text/plain; charset=Shift_JIS" } },
    { id: "clock-skew", rule: "CHAOS-010", enabled: true, method: "*", pathPattern: "*", trigger: { type: "always" }, params: { offsetSeconds: -86400 } }
  ],
  "auth-and-state": [
    { id: "auth-expiry", rule: "CHAOS-015", enabled: true, method: "*", pathPattern: "*", trigger: { type: "always" }, params: { burstSize: 3 } },
    { id: "stale-read", rule: "CHAOS-017", enabled: true, method: "GET", pathPattern: "*", trigger: { type: "always" }, params: { ttlMs: 4000 } }
  ]
};

export function profileRules(name: string): ChaosRuleConfig[] {
  const rules = BUILTIN_PROFILES[name];
  if (!rules) throw new Error(`Unknown ChaosForge profile: ${name}`);
  return rules.map((rule) => ({ ...rule, params: rule.params ? { ...rule.params } : undefined }));
}
