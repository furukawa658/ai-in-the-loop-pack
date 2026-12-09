export type ChaosRuleId =
  | "CHAOS-001" | "CHAOS-002" | "CHAOS-003" | "CHAOS-004" | "CHAOS-005"
  | "CHAOS-006" | "CHAOS-007" | "CHAOS-008" | "CHAOS-009" | "CHAOS-010"
  | "CHAOS-011" | "CHAOS-012" | "CHAOS-013" | "CHAOS-014"
  | "CHAOS-015" | "CHAOS-016" | "CHAOS-017" | "CHAOS-018"
  | "CHAOS-019" | "CHAOS-020" | "CHAOS-021" | "CHAOS-022"
  | "CHAOS-023" | "CHAOS-024";

export type DeterministicTrigger =
  | { type: "always" }
  | { type: "rate"; ratio: number }
  | { type: "mask"; pattern: ReadonlyArray<0 | 1> }
  | { type: "every"; n: number; offset?: number }
  | { type: "burst"; maxPerSecond: number };

export interface ChaosRuleConfig {
  id: string;
  rule: ChaosRuleId;
  enabled: boolean;
  method?: string;
  pathPattern?: string;
  trigger: DeterministicTrigger;
  params?: Record<string, unknown>;
}

export interface MockRouteConfig {
  method: string;
  path: string;
  status?: number;
  headers?: Record<string, string>;
  body: unknown;
}

export interface ChaosForgeConfig {
  port: number;
  targetUrl?: string;
  profile?: string;
  rules: ChaosRuleConfig[];
  mockRoutes?: MockRouteConfig[];
  traceFile?: string;
  maxPayloadRepetitions?: number;
  maxNestedJsonDepth?: number;
  maxRequestBodyBytes?: number;
  upstreamTimeoutMs?: number;
}

export type ChaosTraceOutcome = "passthrough" | "mocked" | "chaos-injected" | "socket-destroyed";

export interface ChaosTraceEvent {
  requestId: string;
  timestamp: string;
  sequence: number;
  method: string;
  path: string;
  matchedRuleConfigId?: string;
  appliedChaos?: ChaosRuleId;
  statusCode?: number;
  latencyMs: number;
  outcome: ChaosTraceOutcome;
  detail: string;
  replayCurl: string;
}
