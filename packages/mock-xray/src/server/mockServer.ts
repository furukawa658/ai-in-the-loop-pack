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
}

export interface RunningMockServer {
  url: string;
  port: number;
  close: () => Promise<void>;
  getStats: () => { totalRequests: number; injectedErrors: number };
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

  // 全プロファイル分の決定論的フィクスチャを事前生成してメモリにキャッシュ
  const fullMatrix = generateFixtureMatrix(ir, { profile: 'all' });
  const modelMap = new Map<string, UnifiedModelIR>();
  for (const m of ir.models) {
    modelMap.set(m.name.toLowerCase(), m);
    modelMap.set(toPluralRoute(m.name), m);
  }

  let totalRequests = 0;
  let injectedErrors = 0;

  const server = http.createServer(async (req, res) => {
    totalRequests++;
    const reqSeq = totalRequests;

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

    const parsedUrl = new URL(req.url ?? '/', `http://${host}:${port}`);
    const pathname = parsedUrl.pathname;

    // ヘルスチェック & スキーマ一覧エンドポイント
    if (pathname === '/__mock__/health') {
      sendJson(res, 200, {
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
      sendJson(res, statusCode, {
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
      sendJson(res, 404, {
        error: `Model route not found for '${pathname}'`,
        availableEndpoints: ir.models.map((m) => `/api/${toPluralRoute(m.name)}`),
      });
      return;
    }

    const allRecords = fullMatrix[matchedModel.name] ?? [];
    const filteredRecords = filterRecords(allRecords, activeProfile, requestedCase);
    const pool = filteredRecords.length > 0 ? filteredRecords : allRecords;

    // 5. HTTPメソッド別レスポンス処理
    const method = (req.method ?? 'GET').toUpperCase();

    if (method === 'GET') {
      // 個別取得: /api/orders/{caseId} または ?__mode=single
      if (subParam || parsedUrl.searchParams.get('__mode') === 'single') {
        const chosen =
          (subParam
            ? pool.find((r) => r.caseId === subParam || r.tag === subParam)
            : undefined) ?? pool[(reqSeq - 1) % pool.length];
        if (!chosen) {
          res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: 'no fixture record available' }));
          return;
        }

        setTraceHeaders(res, chosen, activeProfile, reqSeq);
        sendJson(res, 200, chosen.payload);
        return;
      }

      // 一覧取得: /api/orders
      res.setHeader('X-Mock-Xray-Profile', activeProfile);
      res.setHeader('X-Mock-Xray-Seq', String(reqSeq));
      sendJson(
        res,
        200,
        pool.map((r) => r.payload)
      );
      return;
    }

    if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
      const bodyText = await readRequestBody(req);
      let parsedBody: Record<string, unknown> = {};
      if (bodyText.trim()) {
        try {
          parsedBody = JSON.parse(bodyText) as Record<string, unknown>;
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON payload' });
          return;
        }
      }

      // evil プロファイル指定時はサーバー側バリデーションエラー(422)シミュレーションも選択可能
      if (parsedUrl.searchParams.get('__validate') === 'strict') {
        const errors = validateAgainstModel(parsedBody, matchedModel);
        if (errors.length > 0) {
          sendJson(res, 422, {
            title: 'Validation Failed (Mock-X-RAY Strict Mode)',
            status: 422,
            errors,
          });
          return;
        }
      }

      const templateRec = pool[(reqSeq - 1) % pool.length];
      if (!templateRec) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'no fixture record available' }));
        return;
      }
      setTraceHeaders(res, templateRec, activeProfile, reqSeq);
      const responsePayload =
        activeProfile === 'happy'
          ? { ...templateRec.payload, ...parsedBody }
          : { ...parsedBody, ...templateRec.payload };

      sendJson(res, method === 'POST' ? 201 : 200, responsePayload);
      return;
    }

    if (method === 'DELETE') {
      res.writeHead(204);
      res.end();
      return;
    }

    sendJson(res, 405, { error: `Method ${method} not allowed` });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;

  return {
    url: `http://${host}:${actualPort}`,
    port: actualPort,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
    getStats: () => ({ totalRequests, injectedErrors }),
  };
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

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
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
