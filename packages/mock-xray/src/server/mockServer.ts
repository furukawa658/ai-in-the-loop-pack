import * as crypto from 'node:crypto';
import * as http from 'node:http';
import { URL } from 'node:url';
import type {
  GeneratedRecord,
  MockProfile,
  UnifiedModelIR,
  UnifiedSchemaIR,
} from '../types.js';
import { generateFixtureMatrix } from '../generator/matrix.js';

export interface MockServerOptions {
  port?: number;
  host?: string;
  defaultProfile?: MockProfile;
  defaultLatencyMs?: number;
  defaultFlakyRate?: number;
  openApiSpec?: Record<string, unknown>;
  maxTraceEntries?: number;
}

export interface MockContractViolation {
  path: string;
  rule: 'type' | 'required' | 'enum' | 'minimum' | 'maximum';
  expected: string;
  actual: string;
}

export interface MockTraceEntry {
  sequence: number;
  timestamp: string;
  method: string;
  path: string;
  status: number;
  profile: string | null;
  caseId: string | null;
  ruleId: string | null;
  requestBodyHash: string | null;
  responseBodyHash: string;
  contractViolations: MockContractViolation[];
}

export interface MockTraceReplayResult {
  sourceSequence: number;
  matched: boolean;
  expectedStatus: number | null;
  actualStatus: number | null;
  expectedProfile: string | null;
  actualProfile: string | null;
  expectedCaseId: string | null;
  actualCaseId: string | null;
  expectedRuleId: string | null;
  actualRuleId: string | null;
  expectedResponseBodyHash: string;
  actualResponseBodyHash: string | null;
  reason: string | null;
}

export interface RunningMockServer {
  url: string;
  port: number;
  close: () => Promise<void>;
  getStats: () => { totalRequests: number; injectedErrors: number };
  getTrace: () => MockTraceEntry[];
  clearTrace: () => void;
  replayTrace: (entries?: readonly MockTraceEntry[]) => Promise<MockTraceReplayResult[]>;
}

export async function startEdgeMockServer(
  ir: UnifiedSchemaIR,
  options: MockServerOptions = {}
): Promise<RunningMockServer> {
  const port = options.port ?? 4010;
  const host = options.host ?? '127.0.0.1';
  const defaultProfile: MockProfile = options.defaultProfile ?? 'all';
  const defaultLatencyMs = options.defaultLatencyMs ?? 0;
  const defaultFlakyRate = options.defaultFlakyRate ?? 0;
  const maxTraceEntries = Math.max(1, options.maxTraceEntries ?? 1000);
  const trace: MockTraceEntry[] = [];
  const replayToken = crypto.randomBytes(24).toString('hex');

  // 全プロファイル分の決定論的フィクスチャを事前生成してメモリにキャッシュ
  const fullMatrix = generateFixtureMatrix(ir, { profile: 'all' });
  const modelMap = new Map<string, UnifiedModelIR>();
  for (const m of ir.models) {
    modelMap.set(m.name.toLowerCase(), m);
    modelMap.set(toPluralRoute(m.name), m);
  }

  let totalRequests = 0;
  let injectedErrors = 0;
  let runningServer: RunningMockServer | null = null;

  const server = http.createServer(async (req, res) => {
    totalRequests++;
    const reqSeq = totalRequests;
    const parsedUrl = new URL(req.url ?? '/', `http://${host}:${port}`);
    const pathname = parsedUrl.pathname;
    const method = (req.method ?? 'GET').toUpperCase();
    let requestBodyText = '';

    const sendJson = (status: number, body: unknown): void => {
      const serializedBody = JSON.stringify(body, null, 2);
      writeJson(res, status, body);
      const isReplayRequest = req.headers['x-mock-xray-replay-token'] === replayToken;
      if (isReplayRequest || pathname.startsWith('/__mock__/')) return;

      trace.push({
        sequence: reqSeq,
        timestamp: new Date().toISOString(),
        method,
        path: pathname,
        status,
        profile: readResponseHeader(res, 'X-Mock-Xray-Profile'),
        caseId: readResponseHeader(res, 'X-Mock-Xray-Case'),
        ruleId: readResponseHeader(res, 'X-Mock-Xray-Rule'),
        requestBodyHash: requestBodyText ? sha256(requestBodyText) : null,
        responseBodyHash: sha256(serializedBody),
        contractViolations: options.openApiSpec
          ? validateOpenApiResponse(options.openApiSpec, method, pathname, status, body)
          : [],
      });
      if (trace.length > maxTraceEntries) trace.splice(0, trace.length - maxTraceEntries);
    };

    // CORS 対応（ブラウザ/Playwright フロントエンド検証用）
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, X-Mock-Profile, X-Mock-Latency, X-Mock-Flaky, X-Mock-Case'
    );
    res.setHeader(
      'Access-Control-Expose-Headers',
      'X-Mock-Xray-Case, X-Mock-Xray-Rule, X-Mock-Xray-Profile, X-Mock-Xray-Seq'
    );

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // ヘルスチェック & スキーマ一覧エンドポイント
    if (pathname === '/__mock__/health') {
      sendJson(200, {
        status: 'ok',
        models: ir.models.map((m) => ({
          name: m.name,
          endpoint: `/api/${toPluralRoute(m.name)}`,
          totalCases: fullMatrix[m.name]?.length ?? 0,
        })),
        stats: { totalRequests, injectedErrors },
      });
      return;
    }

    if (pathname === '/__mock__/trace/replay') {
      if (method !== 'POST') {
        sendJson(405, { error: `Method ${method} not allowed` });
        return;
      }
      if (!runningServer) {
        sendJson(503, { error: 'mock server is not ready' });
        return;
      }

      try {
        const bodyText = await readRequestBody(req);
        const request = bodyText.trim()
          ? (JSON.parse(bodyText) as { entries?: MockTraceEntry[] })
          : {};
        const entries = Array.isArray(request.entries) ? request.entries : runningServer.getTrace();
        const results = await runningServer.replayTrace(entries);
        sendJson(200, { results });
      } catch (error) {
        sendJson(400, { error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }

    if (pathname === '/__mock__/trace') {
      if (method === 'GET') {
        sendJson(200, { entries: trace.map((entry) => ({ ...entry })) });
      } else if (method === 'DELETE') {
        trace.length = 0;
        sendJson(200, { status: 'cleared' });
      } else {
        sendJson(405, { error: `Method ${method} not allowed` });
      }
      return;
    }

    // 1. X-Mock-Latency 遅延注入
    const latencyHeader = req.headers['x-mock-latency'] ?? parsedUrl.searchParams.get('__latency');
    const latencyMs = clampNumber(
      latencyHeader !== null && latencyHeader !== undefined ? Number(latencyHeader) : defaultLatencyMs,
      0,
      30000
    );
    if (latencyMs > 0) {
      await sleep(latencyMs);
    }

    // 2. X-Mock-Flaky 決定論的障害注入（Bresenham方式で一定間隔エラー再現）
    const flakyHeader = req.headers['x-mock-flaky'] ?? parsedUrl.searchParams.get('__flaky');
    const flakyRate = clampNumber(
      flakyHeader !== null && flakyHeader !== undefined ? Number(flakyHeader) : defaultFlakyRate,
      0,
      1
    );
    if (shouldInjectDeterministicFault(reqSeq, flakyRate)) {
      injectedErrors++;
      const isRateLimit = injectedErrors % 2 === 0;
      const statusCode = isRateLimit ? 429 : 503;
      if (isRateLimit) res.setHeader('Retry-After', '1');
      res.setHeader('X-Mock-Xray-Seq', String(reqSeq));
      sendJson(statusCode, {
        error: isRateLimit ? 'Too Many Requests (Injected by Mock-X-RAY)' : 'Service Unavailable (Injected by Mock-X-RAY)',
        code: isRateLimit ? 'MOCK_FLAKY_429' : 'MOCK_FLAKY_503',
        requestSeq: reqSeq,
        flakyRate,
      });
      return;
    }

    // 3. プロファイル & ケース指定の解決
    const rawProfile = String(
      req.headers['x-mock-profile'] ?? parsedUrl.searchParams.get('__profile') ?? defaultProfile
    ).toLowerCase() as MockProfile;
    const activeProfile: MockProfile = ['happy', 'boundary', 'evil', 'null-storm', 'all'].includes(rawProfile)
      ? rawProfile
      : defaultProfile;
    const requestedCase = String(
      req.headers['x-mock-case'] ?? parsedUrl.searchParams.get('__case') ?? ''
    );

    // 4. ルート解決: /api/{model} または /api/{model}/{idOrCase}
    const segments = pathname.replace(/^\/+|\/+$/g, '').split('/');
    const apiIdx = segments[0] === 'api' ? 1 : 0;
    const modelSlug = (segments[apiIdx] ?? '').toLowerCase();
    const subParam = segments[apiIdx + 1];

    const matchedModel = modelMap.get(modelSlug) ?? (ir.models.length === 1 ? ir.models[0] : undefined);
    if (!matchedModel) {
      sendJson(404, {
        error: `Model route not found for '${pathname}'`,
        availableEndpoints: ir.models.map((m) => `/api/${toPluralRoute(m.name)}`),
      });
      return;
    }

    const allRecords = fullMatrix[matchedModel.name] ?? [];
    const filteredRecords = filterRecords(allRecords, activeProfile, requestedCase);
    const pool = filteredRecords.length > 0 ? filteredRecords : allRecords;

    // 5. HTTPメソッド別レスポンス処理
    if (method === 'GET') {
      // 個別取得: /api/orders/{caseId} または ?__mode=single
      if (subParam || parsedUrl.searchParams.get('__mode') === 'single') {
        const chosen =
          (subParam
            ? pool.find((r) => r.caseId === subParam || r.tag === subParam)
            : undefined) ?? pool[(reqSeq - 1) % pool.length];
        if (!chosen) {
          sendJson(404, { error: 'no fixture record available' });
          return;
        }

        setTraceHeaders(res, chosen, activeProfile, reqSeq);
        sendJson(200, chosen.payload);
        return;
      }

      // 一覧取得: /api/orders
      res.setHeader('X-Mock-Xray-Profile', activeProfile);
      res.setHeader('X-Mock-Xray-Seq', String(reqSeq));
      sendJson(200, pool.map((r) => r.payload));
      return;
    }

    if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
      const bodyText = await readRequestBody(req);
      requestBodyText = bodyText;
      let parsedBody: Record<string, unknown> = {};
      if (bodyText.trim()) {
        try {
          parsedBody = JSON.parse(bodyText) as Record<string, unknown>;
        } catch {
          sendJson(400, { error: 'Invalid JSON payload' });
          return;
        }
      }

      // evil プロファイル指定時はサーバー側バリデーションエラー(422)シミュレーションも選択可能
      if (parsedUrl.searchParams.get('__validate') === 'strict') {
        const errors = validateAgainstModel(parsedBody, matchedModel);
        if (errors.length > 0) {
          sendJson(422, {
            title: 'Validation Failed (Mock-X-RAY Strict Mode)',
            status: 422,
            errors,
          });
          return;
        }
      }

      const templateRec = pool[(reqSeq - 1) % pool.length];
      if (!templateRec) {
        sendJson(404, { error: 'no fixture record available' });
        return;
      }
      setTraceHeaders(res, templateRec, activeProfile, reqSeq);
      const responsePayload =
        activeProfile === 'happy'
          ? { ...templateRec.payload, ...parsedBody }
          : { ...parsedBody, ...templateRec.payload };

      sendJson(method === 'POST' ? 201 : 200, responsePayload);
      return;
    }

    if (method === 'DELETE') {
      res.writeHead(204);
      res.end();
      return;
    }

    sendJson(405, { error: `Method ${method} not allowed` });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;

  runningServer = {
    url: `http://${host}:${actualPort}`,
    port: actualPort,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
    getStats: () => ({ totalRequests, injectedErrors }),
    getTrace: () => trace.map((entry) => ({ ...entry, contractViolations: entry.contractViolations.map((violation) => ({ ...violation })) })),
    clearTrace: () => {
      trace.length = 0;
    },
    replayTrace: async (entries = trace) => {
      const results: MockTraceReplayResult[] = [];
      for (const entry of entries) {
        if (entry.method !== 'GET') {
          results.push({
            sourceSequence: entry.sequence,
            matched: false,
            expectedStatus: entry.status,
            actualStatus: null,
            expectedProfile: entry.profile,
            actualProfile: null,
            expectedCaseId: entry.caseId,
            actualCaseId: null,
            expectedRuleId: entry.ruleId,
            actualRuleId: null,
            expectedResponseBodyHash: entry.responseBodyHash,
            actualResponseBodyHash: null,
            reason: 'request body is not retained; only GET traces can be replayed',
          });
          continue;
        }

        const headers: Record<string, string> = { 'X-Mock-Xray-Replay-Token': replayToken };
        if (entry.profile) headers['X-Mock-Profile'] = entry.profile;
        if (entry.caseId) headers['X-Mock-Case'] = entry.caseId;
        const replayPath = entry.caseId ? `${entry.path}?__mode=single` : entry.path;

        try {
          const replayed = await fetch(`http://${host}:${actualPort}${replayPath}`, { headers });
          const replayedBody = await replayed.text();
          const actualResponseBodyHash = sha256(replayedBody);
          const actualProfile = replayed.headers.get('X-Mock-Xray-Profile');
          const actualCaseId = replayed.headers.get('X-Mock-Xray-Case');
          const actualRuleId = replayed.headers.get('X-Mock-Xray-Rule');
          results.push({
            sourceSequence: entry.sequence,
            matched:
              replayed.status === entry.status &&
              actualProfile === entry.profile &&
              actualCaseId === entry.caseId &&
              actualRuleId === entry.ruleId &&
              actualResponseBodyHash === entry.responseBodyHash,
            expectedStatus: entry.status,
            actualStatus: replayed.status,
            expectedProfile: entry.profile,
            actualProfile,
            expectedCaseId: entry.caseId,
            actualCaseId,
            expectedRuleId: entry.ruleId,
            actualRuleId,
            expectedResponseBodyHash: entry.responseBodyHash,
            actualResponseBodyHash,
            reason: null,
          });
        } catch (error) {
          results.push({
            sourceSequence: entry.sequence,
            matched: false,
            expectedStatus: entry.status,
            actualStatus: null,
            expectedProfile: entry.profile,
            actualProfile: null,
            expectedCaseId: entry.caseId,
            actualCaseId: null,
            expectedRuleId: entry.ruleId,
            actualRuleId: null,
            expectedResponseBodyHash: entry.responseBodyHash,
            actualResponseBodyHash: null,
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return results;
    },
  };
  return runningServer;
}

export function serializeTraceJsonl(entries: readonly MockTraceEntry[]): string {
  return entries.length > 0 ? `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n` : '';
}

function filterRecords(
  records: GeneratedRecord[],
  profile: MockProfile,
  requestedCase: string
): GeneratedRecord[] {
  let out = records;
  if (profile !== 'all') {
    out = out.filter((r) => r.profile === profile);
  }
  if (requestedCase) {
    const exact = records.filter(
      (r) =>
        r.caseId.toLowerCase().includes(requestedCase.toLowerCase()) ||
        r.tag.toLowerCase() === requestedCase.toLowerCase() ||
        r.ruleId.toLowerCase() === requestedCase.toLowerCase()
    );
    if (exact.length > 0) return exact;
  }
  return out;
}

function validateAgainstModel(
  body: Record<string, unknown>,
  model: UnifiedModelIR
): { field: string; message: string }[] {
  const errors: { field: string; message: string }[] = [];
  for (const f of model.fields) {
    const val = body[f.name];
    if (f.required && (val === undefined || (!f.nullable && val === null))) {
      errors.push({ field: f.name, message: `${f.name} is required and cannot be null.` });
      continue;
    }
    if (typeof val === 'string' && f.constraints.maxLength !== undefined && val.length > f.constraints.maxLength) {
      errors.push({ field: f.name, message: `${f.name} exceeds maxLength ${f.constraints.maxLength}.` });
    }
    if (typeof val === 'number') {
      if (f.constraints.min !== undefined && val < f.constraints.min) {
        errors.push({ field: f.name, message: `${f.name} must be >= ${f.constraints.min}.` });
      }
      if (f.constraints.max !== undefined && val > f.constraints.max) {
        errors.push({ field: f.name, message: `${f.name} must be <= ${f.constraints.max}.` });
      }
    }
  }
  return errors;
}

function shouldInjectDeterministicFault(seq: number, rate: number): boolean {
  if (rate <= 0) return false;
  if (rate >= 1) return true;
  return Math.floor(seq * rate) > Math.floor((seq - 1) * rate);
}

function setTraceHeaders(
  res: http.ServerResponse,
  rec: GeneratedRecord,
  profile: MockProfile,
  seq: number
): void {
  res.setHeader('X-Mock-Xray-Case', rec.caseId);
  res.setHeader('X-Mock-Xray-Rule', rec.ruleId);
  res.setHeader('X-Mock-Xray-Profile', profile);
  res.setHeader('X-Mock-Xray-Seq', String(seq));
}

function readResponseHeader(res: http.ServerResponse, name: string): string | null {
  const value = res.getHeader(name);
  return value === undefined ? null : String(Array.isArray(value) ? value[0] : value);
}

function validateOpenApiResponse(
  spec: Record<string, unknown>,
  method: string,
  requestPath: string,
  status: number,
  body: unknown
): MockContractViolation[] {
  const paths = spec.paths;
  if (!paths || typeof paths !== 'object') return [];

  const pathEntries = Object.entries(paths as Record<string, unknown>);
  const matchedPath =
    pathEntries.find(([candidate]) => candidate === requestPath)?.[1] ??
    pathEntries.find(([candidate]) => matchOpenApiPath(candidate, requestPath))?.[1];
  if (!matchedPath || typeof matchedPath !== 'object') return [];

  const operation = (matchedPath as Record<string, unknown>)[method.toLowerCase()];
  if (!operation || typeof operation !== 'object') return [];
  const responses = (operation as Record<string, unknown>).responses;
  if (!responses || typeof responses !== 'object') return [];

  const responseMap = responses as Record<string, unknown>;
  const response = responseMap[String(status)] ?? responseMap.default;
  if (!response || typeof response !== 'object') return [];
  const content = (response as Record<string, unknown>).content;
  if (!content || typeof content !== 'object') return [];
  const jsonMedia = (content as Record<string, unknown>)['application/json'];
  if (!jsonMedia || typeof jsonMedia !== 'object') return [];
  const schema = (jsonMedia as Record<string, unknown>).schema;
  if (!schema || typeof schema !== 'object') return [];

  return validateJsonSchema(schema as Record<string, unknown>, body, '', spec);
}

function validateJsonSchema(
  schema: Record<string, unknown>,
  value: unknown,
  currentPath: string,
  spec: Record<string, unknown>
): MockContractViolation[] {
  const resolved = resolveOpenApiReference(schema, spec);
  const violations: MockContractViolation[] = [];
  const expectedType = resolved.type;
  const actualType = jsonType(value);

  if (typeof expectedType === 'string' && !matchesJsonType(expectedType, value)) {
    violations.push({
      path: currentPath || '$',
      rule: 'type',
      expected: expectedType,
      actual: actualType,
    });
    return violations;
  }

  if (Array.isArray(resolved.enum) && !resolved.enum.some((entry) => entry === value)) {
    violations.push({ path: currentPath || '$', rule: 'enum', expected: JSON.stringify(resolved.enum), actual: String(value) });
  }
  if (typeof value === 'number') {
    if (typeof resolved.minimum === 'number' && value < resolved.minimum) {
      violations.push({ path: currentPath || '$', rule: 'minimum', expected: String(resolved.minimum), actual: String(value) });
    }
    if (typeof resolved.maximum === 'number' && value > resolved.maximum) {
      violations.push({ path: currentPath || '$', rule: 'maximum', expected: String(resolved.maximum), actual: String(value) });
    }
  }

  if (expectedType === 'array' && Array.isArray(value)) {
    const itemSchema = resolved.items;
    if (itemSchema && typeof itemSchema === 'object') {
      value.forEach((item, index) => {
        violations.push(...validateJsonSchema(itemSchema as Record<string, unknown>, item, `${currentPath}[${index}]`, spec));
      });
    }
  }

  if (expectedType === 'object' && value && typeof value === 'object' && !Array.isArray(value)) {
    const objectValue = value as Record<string, unknown>;
    const required = Array.isArray(resolved.required) ? resolved.required.filter((item): item is string => typeof item === 'string') : [];
    for (const requiredKey of required) {
      if (!(requiredKey in objectValue)) {
        violations.push({
          path: `${currentPath ? `${currentPath}.` : ''}${requiredKey}`,
          rule: 'required',
          expected: 'present',
          actual: 'missing',
        });
      }
    }
    const properties = resolved.properties;
    if (properties && typeof properties === 'object') {
      for (const [key, propertySchema] of Object.entries(properties as Record<string, unknown>)) {
        if (!(key in objectValue) || !propertySchema || typeof propertySchema !== 'object') continue;
        const propertyPath = `${currentPath ? `${currentPath}.` : ''}${key}`;
        violations.push(...validateJsonSchema(propertySchema as Record<string, unknown>, objectValue[key], propertyPath, spec));
      }
    }
  }

  return violations;
}

function resolveOpenApiReference(
  schema: Record<string, unknown>,
  spec: Record<string, unknown>,
  visitedRefs = new Set<string>()
): Record<string, unknown> {
  if (typeof schema.$ref !== 'string' || !schema.$ref.startsWith('#/')) return schema;
  if (visitedRefs.has(schema.$ref)) return schema;

  let current: unknown = spec;
  for (const segment of schema.$ref.slice(2).split('/')) {
    if (!current || typeof current !== 'object' || !(segment in (current as object))) return schema;
    current = (current as Record<string, unknown>)[segment];
  }
  if (!current || typeof current !== 'object') return schema;

  const { $ref, ...siblings } = schema;
  const nextVisited = new Set(visitedRefs);
  nextVisited.add($ref);
  return resolveOpenApiReference({ ...(current as Record<string, unknown>), ...siblings }, spec, nextVisited);
}

function matchOpenApiPath(template: string, actual: string): boolean {
  const templateSegments = template.split('/');
  const actualSegments = actual.split('/');
  return templateSegments.length === actualSegments.length && templateSegments.every((segment, index) =>
    segment.startsWith('{') && segment.endsWith('}') ? true : segment === actualSegments[index]
  );
}

function matchesJsonType(expectedType: string, value: unknown): boolean {
  if (expectedType === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (expectedType === 'number') return typeof value === 'number';
  if (expectedType === 'array') return Array.isArray(value);
  if (expectedType === 'object') return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  if (expectedType === 'null') return value === null;
  return typeof value === expectedType;
}

function jsonType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function writeJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body, null, 2);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.writeHead(status);
  res.end(payload);
}

function readRequestBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

function toPluralRoute(modelName: string): string {
  const clean = modelName.replace(/(?:Dto|Schema|Request|Response|Model)$/i, '').toLowerCase();
  return clean.endsWith('s') ? clean : `${clean}s`;
}

function clampNumber(val: number, min: number, max: number): number {
  if (Number.isNaN(val)) return min;
  return Math.max(min, Math.min(max, val));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
