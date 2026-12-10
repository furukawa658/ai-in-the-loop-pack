import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { parseCSharpToIR } from '../src/parsers/csharp.js';
import { parseOpenApiToIR } from '../src/parsers/openapi.js';
import { parseZodToIR } from '../src/parsers/zod.js';
import { generateFixtureMatrix } from '../src/generator/matrix.js';
import { exportFixturesToSqlite } from '../src/generator/sqliteOut.js';
import { scanFixtureContent, scanFixtureFile } from '../src/scanner.js';
import { MockXrayAdapter } from '../src/adapter.js';
import {
  serializeTraceJsonl,
  startEdgeMockServer,
  type RunningMockServer,
} from '../src/server/mockServer.js';

describe('Mock-X-RAY Core Suite', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-xray-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // =========================================================================
  // 1. スキーマパーサ検証 (C# DTO / OpenAPI 3.1 / Zod)
  // =========================================================================
  describe('1. Unified Schema Parsers', () => {
    it('C# DTO / record / DataAnnotations / Enum を UnifiedSchemaIR へ変換できる', () => {
      const csharpSource = `
        public enum OrderStatus { Pending = 0, Confirmed = 1, Cancelled = 9 }

        public record OrderRequestDto
        {
            [Required, StringLength(30, MinimumLength = 2)]
            public required string CustomerName { get; init; }

            [Range(100, 999999)]
            [Column(TypeName = "decimal(18,2)")]
            public decimal TotalAmount { get; init; }

            public DateTimeOffset? ScheduledAt { get; init; }
            public Guid CorrelationId { get; init; }
            public OrderStatus Status { get; init; }
            public List<string> Tags { get; init; } = new();
        }
      `;

      const ir = parseCSharpToIR(csharpSource, 'OrderRequestDto.cs');
      expect(ir.models).toHaveLength(1);

      const model = ir.models[0]!;
      expect(model.name).toBe('OrderRequestDto');
      expect(model.source).toBe('csharp');

      const nameField = model.fields.find((f) => f.name === 'CustomerName')!;
      expect(nameField.type).toBe('string');
      expect(nameField.required).toBe(true);
      expect(nameField.nullable).toBe(false);
      expect(nameField.constraints.maxLength).toBe(30);
      expect(nameField.constraints.minLength).toBe(2);

      const amountField = model.fields.find((f) => f.name === 'TotalAmount')!;
      expect(amountField.type).toBe('number');
      expect(amountField.constraints.min).toBe(100);
      expect(amountField.constraints.max).toBe(999999);
      expect(amountField.constraints.precision).toBe(18);
      expect(amountField.constraints.scale).toBe(2);

      const schedField = model.fields.find((f) => f.name === 'ScheduledAt')!;
      expect(schedField.type).toBe('datetime');
      expect(schedField.nullable).toBe(true);
      expect(schedField.required).toBe(false);

      const statusField = model.fields.find((f) => f.name === 'Status')!;
      expect(statusField.type).toBe('enum');
      expect(statusField.constraints.enumValues).toEqual([0, 1, 9]);

      const tagsField = model.fields.find((f) => f.name === 'Tags')!;
      expect(tagsField.isArray).toBe(true);
      expect(tagsField.elementType).toBe('string');
    });

    it('OpenAPI 3.1 ($ref, allOf, type配列nullable) を UnifiedSchemaIR へ変換できる', () => {
      const openApiSpec = {
        openapi: '3.1.0',
        components: {
          schemas: {
            BaseEntity: {
              type: 'object',
              required: ['id'],
              properties: {
                id: { type: 'string', format: 'uuid' },
              },
            },
            UserProfile: {
              allOf: [
                { $ref: '#/components/schemas/BaseEntity' },
                {
                  type: 'object',
                  required: ['email', 'age'],
                  properties: {
                    email: { type: 'string', format: 'email', maxLength: 100 },
                    age: { type: 'integer', minimum: 0, maximum: 150 },
                    nickname: { type: ['string', 'null'], maxLength: 20 },
                  },
                },
              ],
            },
          },
        },
      };

      const ir = parseOpenApiToIR(openApiSpec, 'openapi.json');
      const userModel = ir.models.find((m) => m.name === 'UserProfile')!;
      expect(userModel).toBeDefined();
      expect(userModel.fields).toHaveLength(4);

      const idField = userModel.fields.find((f) => f.name === 'id')!;
      expect(idField.type).toBe('uuid');
      expect(idField.required).toBe(true);

      const nickField = userModel.fields.find((f) => f.name === 'nickname')!;
      expect(nickField.type).toBe('string');
      expect(nickField.nullable).toBe(true);
      expect(nickField.required).toBe(false);
      expect(nickField.constraints.maxLength).toBe(20);
    });

    it('TypeScript Zod スキーマのメソッドチェーン制約を静的抽出できる', () => {
      const zodCode = `
        import { z } from 'zod';

        export const InvoiceSchema = z.object({
          invoiceNo: z.string().min(5).max(16),
          amount: z.number().int().min(0).max(5000000),
          taxRate: z.number().nonnegative(),
          issuedAt: z.string().datetime(),
          memo: z.string().max(200).nullish(),
          items: z.array(z.string()).min(1).max(5),
        });
      `;

      const ir = parseZodToIR(zodCode, 'invoice.schema.ts');
      expect(ir.models).toHaveLength(1);
      const model = ir.models[0]!;
      expect(model.name).toBe('InvoiceSchema');

      const amount = model.fields.find((f) => f.name === 'amount')!;
      expect(amount.type).toBe('integer');
      expect(amount.constraints.min).toBe(0);
      expect(amount.constraints.max).toBe(5000000);

      const memo = model.fields.find((f) => f.name === 'memo')!;
      expect(memo.nullable).toBe(true);
      expect(memo.required).toBe(false);

      const items = model.fields.find((f) => f.name === 'items')!;
      expect(items.isArray).toBe(true);
      expect(items.constraints.minItems).toBe(1);
      expect(items.constraints.maxItems).toBe(5);
    });
  });

  // =========================================================================
  // 2. 決定論的エッジケース生成 (MOCK-001 〜 MOCK-010)
  // =========================================================================
  describe('2. Deterministic Edge Vector Generator', () => {
    it('同一スキーマから常に完全一致の決定論的マトリクスを生成する', () => {
      const csharp = `
        public class ProductDto {
          [Required, StringLength(10)]
          public required string Name { get; set; }
          [Range(1, 100)]
          public int Stock { get; set; }
          public DateTime UpdatedAt { get; set; }
        }
      `;
      const ir = parseCSharpToIR(csharp);
      const run1 = generateFixtureMatrix(ir, { profile: 'all' });
      const run2 = generateFixtureMatrix(ir, { profile: 'all' });

      // 乱数ゼロのためバイト単位で完全一致する
      expect(JSON.stringify(run1)).toBe(JSON.stringify(run2));

      const records = run1.ProductDto;
      const ruleIds = new Set(records!.map((r) => r.ruleId));

      expect(ruleIds.has('HAPPY-000')).toBe(true);
      expect(ruleIds.has('MOCK-001')).toBe(true); // 数値境界 (0, -1, 101, Int32.Max)
      expect(ruleIds.has('MOCK-003')).toBe(true); // 文字列長 (maxLength=10, 11)
      expect(ruleIds.has('MOCK-004')).toBe(true); // サロゲートペア (𠮷野家, ZWJ絵文字)
      expect(ruleIds.has('MOCK-005')).toBe(true); // CP932機種依存文字 (㈱, 髙, 﨑, 〜/～)
      expect(ruleIds.has('MOCK-006')).toBe(true); // NULLバイト・CRLF・XSSプローブ
      expect(ruleIds.has('MOCK-007')).toBe(true); // JST日付またぎ・うるう年
      expect(ruleIds.has('MOCK-008')).toBe(true); // explicit null / 必須キー欠損

      // 境界値超過ケースが正確に maxLength + 1 (11文字) で生成されているか検証
      const overflowRec = records!.find((r) => r.caseId === 'ProductDto__Name__max_length_plus_one')!;
      expect(overflowRec).toBeDefined();
      expect((overflowRec.payload.Name as string).length).toBe(11);
    });
  });

  // =========================================================================
  // 3. node:sqlite 実テーブル出力 & DB制約検証
  // =========================================================================
  describe('3. node:sqlite Real Table Export', () => {
    it('SQLite実テーブルを作成し、NOT NULL違反の記録とエッジケース行の格納を行う', () => {
      const csharp = `
        public class Customer {
          [Required]
          public required string FullName { get; set; }
          public string? Nickname { get; set; }
          public int Age { get; set; }
        }
      `;
      const ir = parseCSharpToIR(csharp);
      const matrix = generateFixtureMatrix(ir, { profile: 'all' });
      const dbPath = path.join(tmpDir, 'edge_test.sqlite');

      const result = exportFixturesToSqlite(dbPath, ir, matrix);

      expect(result.tablesCreated).toContain('Customer');
      expect(result.rowsInserted).toBeGreaterThan(10);
      // FullName が NOT NULL のため、FullName=null / キー欠損ケースは DB 制約で弾かれ記録される
      expect(result.rejectedRows.some((r) => r.caseId.includes('FullName__explicit_null'))).toBe(true);

      // 生成された SQLite DB を直接開いてサロゲートペア・機種依存文字が格納されているか確認
      const db = new DatabaseSync(dbPath);
      const surrogateRow = db
        .prepare(`SELECT FullName FROM Customer WHERE _case_id = ?`)
        .get('Customer__FullName__surrogate_pair_kanji') as { FullName: string } | undefined;

      expect(surrogateRow).toBeDefined();
      expect(surrogateRow!.FullName).toContain('𠮷野家');

      const metaCount = db.prepare(`SELECT COUNT(*) as cnt FROM _mock_xray_cases`).get() as { cnt: number };
      expect(metaCount.cnt).toBe(matrix.Customer!.length);
      db.close();
    });
  });

  // =========================================================================
  // 4. scanner.ts 正常系バイアス監査ルール (MOCK-AUDIT-001 〜 008)
  // =========================================================================
  describe('4. Fixture Scanner (Happy-Path Bias Detection)', () => {
    it('AIが生成しがちな「山田太郎・1000円」だけのフィクスチャに低スコアと警告を出す', () => {
      const aiGeneratedJson = JSON.stringify(
        [
          {
            CustomerName: '山田太郎',
            Email: 'test1@example.com',
            Amount: 1000,
            CreatedAt: '2026-04-01T10:00:00Z',
            Tags: ['normal'],
          },
          {
            CustomerName: '鈴木花子',
            Email: 'sample2@example.com',
            Amount: 2500,
            CreatedAt: '2026-04-02T11:00:00Z',
            Tags: ['vip'],
          },
        ],
        null,
        2
      );

      const summary = scanFixtureContent(aiGeneratedJson, 'Order.fixtures.json');

      expect(summary.edgeCoverageScore).toBe(0);
      const rules = summary.diagnostics.map((d) => d.ruleId);

      expect(rules).toContain('MOCK-AUDIT-001'); // 0/負数なし
      expect(rules).toContain('MOCK-AUDIT-002'); // 空文字/空白なし
      expect(rules).toContain('MOCK-AUDIT-003'); // サロゲートペアなし
      expect(rules).toContain('MOCK-AUDIT-004'); // CP932機種依存文字なし
      expect(rules).toContain('MOCK-AUDIT-005'); // NULLなし
      expect(rules).toContain('MOCK-AUDIT-006'); // JST日付またぎなし
      expect(rules).toContain('MOCK-AUDIT-007'); // 空配列なし
      expect(rules).toContain('MOCK-AUDIT-008'); // AI定型ダミー値偏重
      expect(summary.observedSignals.aiClichéHits).toEqual(
        expect.arrayContaining(['山田太郎', '鈴木花子', 'test1@example.com'])
      );
    });
  });

  // =========================================================================
  // 5. adapter.ts スナップショット差分 & 非破壊自己修復 (heal)
  // =========================================================================
  describe('5. MockXrayAdapter (Snapshot Diff & Non-Destructive Self-Heal)', () => {
    it('スキーマ変更によるエッジケースの追加・消失を diff() で検出できる', () => {
      const schemaV1Path = path.join(tmpDir, 'UserV1.cs');
      const schemaV2Path = path.join(tmpDir, 'UserV2.cs');

      fs.writeFileSync(
        schemaV1Path,
        `public class User { public string Name { get; set; } }`,
        'utf-8'
      );
      fs.writeFileSync(
        schemaV2Path,
        `public class User { public string Name { get; set; } public int Age { get; set; } }`,
        'utf-8'
      );

      const adapter = new MockXrayAdapter();
      const snap1 = adapter.createSnapshot([schemaV1Path]);
      const snap2 = adapter.createSnapshot([schemaV2Path]);

      const diffs = adapter.diff(snap1, snap2);
      expect(diffs.some((d) => d.kind === 'added_case' && d.caseId.includes('User__Age__'))).toBe(true);
    });

    it('既存の正常系配列JSONを破壊せず、不足エッジケースを追記してスコアを 100 に修復する', () => {
      const schemaPath = path.join(tmpDir, 'PaymentDto.cs');
      const fixturePath = path.join(tmpDir, 'PaymentDto.fixtures.json');

      fs.writeFileSync(
        schemaPath,
        `
        public class PaymentDto {
          [Required, StringLength(40)]
          public required string PayerName { get; set; }
          public decimal Price { get; set; }
          public DateTime PaidAt { get; set; }
          public List<string> Notes { get; set; } = new();
        }
        `,
        'utf-8'
      );

      // 最初はAIが作った正常系1件だけのプレーン配列
      fs.writeFileSync(
        fixturePath,
        JSON.stringify(
          [
            {
              PayerName: '山田太郎',
              Price: 5000,
              PaidAt: '2026-05-01T12:00:00Z',
              Notes: ['初回決済'],
            },
          ],
          null,
          2
        ),
        'utf-8'
      );

      const adapter = new MockXrayAdapter({ schemaPaths: [schemaPath] });
      const before = adapter.scan(fixturePath);
      expect(before.metadata.edgeCoverageScore).toBe(0);

      const healResult = adapter.applyAutoFixes(fixturePath);
      expect(healResult.healed).toBe(true);
      expect(healResult.addedRecords).toBeGreaterThan(15);
      expect(healResult.afterScore).toBe(100);

      // 修復後のファイルを検証：元の「山田太郎」が先頭に維持されたまま、エッジケースが追記されている
      const healedArray = JSON.parse(fs.readFileSync(fixturePath, 'utf-8')) as Record<string, unknown>[];
      expect(healedArray[0]!.PayerName).toBe('山田太郎');
      expect(healedArray.some((item) => item.PayerName === null)).toBe(true);
      expect(healedArray.some((item) => typeof item.PayerName === 'string' && item.PayerName.includes('𠮷野家'))).toBe(true);
      expect(healedArray.some((item) => Array.isArray(item.Notes) && item.Notes.length === 0)).toBe(true);

      // 冪等性チェック：2回目の heal では重複追加されない
      const secondHeal = adapter.applyAutoFixes(fixturePath);
      expect(secondHeal.addedRecords).toBe(0);
      expect(secondHeal.healed).toBe(false);

      // 修復後の再スキャンで警告ゼロを確認
      const after = scanFixtureFile(fixturePath);
      expect(after.edgeCoverageScore).toBe(100);
      expect(after.diagnostics).toHaveLength(0);
    });
  });

  // =========================================================================
  // 6. startEdgeMockServer カオスモックサーバー統合テスト
  // =========================================================================
  describe('6. Edge Chaos Mock Server (HTTP Runtime)', () => {
    let server: RunningMockServer | null = null;

    afterEach(async () => {
      if (server) {
        await server.close();
        server = null;
      }
    });

    const sampleDto = `
      public class OrderDto
      {
          [Required, StringLength(15)]
          public required string CustomerName { get; set; }

          [Range(0, 100000)]
          public int Amount { get; set; }
      }
    `;

    it('X-Mock-Profile ヘッダと ?__case= クエリで返却ペイロードを決定論的に切り替えられる', async () => {
      const ir = parseCSharpToIR(sampleDto);
      server = await startEdgeMockServer(ir, { port: 0, defaultProfile: 'all' });

      // 1. happy プロファイル: 正常系1件のみ返却
      const happyRes = await fetch(`${server.url}/api/orders`, {
        headers: { 'X-Mock-Profile': 'happy' },
      });
      expect(happyRes.status).toBe(200);
      expect(happyRes.headers.get('x-mock-xray-profile')).toBe('happy');
      const happyList = (await happyRes.json()) as Record<string, unknown>[];
      expect(happyList).toHaveLength(1);
      expect(happyList[0]!.CustomerName).toBe('正常テスト文字列');

      // 2. null-storm プロファイル: NULL / 欠損ケースのみに絞り込まれる
      const nullRes = await fetch(`${server.url}/api/orders`, {
        headers: { 'X-Mock-Profile': 'null-storm' },
      });
      expect(nullRes.status).toBe(200);
      const nullList = (await nullRes.json()) as Record<string, unknown>[];
      expect(nullList.length).toBeGreaterThanOrEqual(2);
      expect(nullList.every((item) => item.CustomerName === null || item.Amount === null)).toBe(true);

      // 3. ?__case=surrogate_pair_kanji & ?__mode=single でサロゲートペアケースをピンポイント取得
      const singleRes = await fetch(
        `${server.url}/api/orders?__mode=single&__case=surrogate_pair_kanji`
      );
      expect(singleRes.status).toBe(200);
      expect(singleRes.headers.get('x-mock-xray-rule')).toBe('MOCK-004');
      const singleItem = (await singleRes.json()) as Record<string, unknown>;
      expect(String(singleItem.CustomerName)).toContain('𠮷野家');
    });

    it('X-Mock-Latency ヘッダで指定した遅延時間（ms）を注入できる', async () => {
      const ir = parseCSharpToIR(sampleDto);
      server = await startEdgeMockServer(ir, { port: 0, defaultProfile: 'happy' });

      const targetDelayMs = 120;
      const start = performance.now();
      const res = await fetch(`${server.url}/api/orders?__mode=single`, {
        headers: { 'X-Mock-Latency': String(targetDelayMs) },
      });
      const elapsed = performance.now() - start;

      expect(res.status).toBe(200);
      // タイマー誤差を考慮し -15ms の許容幅で遅延発生を検証
      expect(elapsed).toBeGreaterThanOrEqual(targetDelayMs - 15);
    });

    it('X-Mock-Flaky ヘッダで決定論的シーケンス通りに 503 / 429 エラーを注入できる', async () => {
      const ir = parseCSharpToIR(sampleDto);
      server = await startEdgeMockServer(ir, { port: 0, defaultProfile: 'happy' });

      // flaky = 0.5 の場合、Bresenham方式により偶数番目（2, 4, 6回目）のリクエストが必ず失敗し、
      // エラー回数の奇数回目は 503、偶数回目は 429 (Retry-After: 1) になる
      const statuses: number[] = [];
      let retryAfterHeader: string | null = null;

      for (let i = 1; i <= 4; i++) {
        const res = await fetch(`${server.url}/api/orders?__mode=single`, {
          headers: { 'X-Mock-Flaky': '0.5' },
        });
        statuses.push(res.status);
        if (res.status === 429) {
          retryAfterHeader = res.headers.get('retry-after');
        }
      }

      expect(statuses).toEqual([200, 503, 200, 429]);
      expect(retryAfterHeader).toBe('1');
      expect(server.getStats()).toEqual({ totalRequests: 4, injectedErrors: 2 });
    });

    it('POST /api/orders?__validate=strict でスキーマ制約違反（必須null・文字数超過・範囲外）を 422 で弾く', async () => {
      const ir = parseCSharpToIR(sampleDto);
      server = await startEdgeMockServer(ir, { port: 0, defaultProfile: 'happy' });

      // 不正ペイロード（CustomerName が null かつ Amount が範囲外 -50）
      const invalidRes = await fetch(`${server.url}/api/orders?__validate=strict`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          CustomerName: null,
          Amount: -50,
        }),
      });

      expect(invalidRes.status).toBe(422);
      const errBody = (await invalidRes.json()) as {
        status: number;
        errors: { field: string; message: string }[];
      };
      expect(errBody.errors.some((e) => e.field === 'CustomerName')).toBe(true);
      expect(errBody.errors.some((e) => e.field === 'Amount')).toBe(true);

      // 正常ペイロードは 201 Created で通過する
      const validRes = await fetch(`${server.url}/api/orders?__validate=strict`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          CustomerName: '𠮷野家テスト',
          Amount: 500,
        }),
      });
      expect(validRes.status).toBe(201);
    });

    it('応答本文を保存せず、ケース情報・本文ハッシュ・OpenAPI契約違反をトレースできる', async () => {
      const ir = parseCSharpToIR(sampleDto);
      const openApiSpec = {
        openapi: '3.1.0',
        paths: {
          '/api/orders': {
            get: {
              responses: {
                '200': {
                  description: 'Orders',
                  content: {
                    'application/json': {
                      schema: {
                        type: 'array',
                        items: {
                          type: 'object',
                          required: ['CustomerName'],
                          properties: {
                            CustomerName: { type: 'integer' },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      };
      server = await startEdgeMockServer(ir, {
        port: 0,
        defaultProfile: 'happy',
        openApiSpec,
      });

      const response = await fetch(`${server.url}/api/orders`);
      expect(response.status).toBe(200);

      const trace = server.getTrace();
      expect(trace).toHaveLength(1);
      expect(trace[0]).toMatchObject({
        method: 'GET',
        path: '/api/orders',
        status: 200,
        profile: 'happy',
      });
      expect(trace[0]!.responseBodyHash).toMatch(/^[a-f0-9]{64}$/);
      expect(trace[0]).not.toHaveProperty('requestBody');
      expect(trace[0]).not.toHaveProperty('responseBody');
      expect(trace[0]!.contractViolations).toContainEqual(
        expect.objectContaining({ path: '[0].CustomerName', rule: 'type' })
      );
    });

    it('GETトレースを同じケースで再生し、状態と本文ハッシュの一致を報告できる', async () => {
      const ir = parseCSharpToIR(sampleDto);
      server = await startEdgeMockServer(ir, { port: 0, defaultProfile: 'all' });

      const response = await fetch(
        `${server.url}/api/orders?__mode=single&__case=surrogate_pair_kanji`
      );
      expect(response.status).toBe(200);
      await response.arrayBuffer();

      const trace = server.getTrace();
      const report = await server.replayTrace(trace);

      expect(report).toHaveLength(1);
      expect(report[0]).toMatchObject({
        matched: true,
        expectedStatus: trace[0]!.status,
        actualStatus: trace[0]!.status,
        expectedProfile: trace[0]!.profile,
        actualProfile: trace[0]!.profile,
        expectedCaseId: trace[0]!.caseId,
        actualCaseId: trace[0]!.caseId,
        expectedRuleId: trace[0]!.ruleId,
        actualRuleId: trace[0]!.ruleId,
        expectedResponseBodyHash: trace[0]!.responseBodyHash,
        actualResponseBodyHash: trace[0]!.responseBodyHash,
      });
      expect(server.getTrace()).toHaveLength(1);
      expect(JSON.parse(serializeTraceJsonl(trace).trim())).toEqual(trace[0]);

      const exported = await fetch(`${server.url}/__mock__/trace`);
      const exportedBody = (await exported.json()) as { entries: unknown[] };
      expect(exportedBody.entries).toHaveLength(1);

      const replayed = await fetch(`${server.url}/__mock__/trace/replay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entries: exportedBody.entries }),
      });
      expect(replayed.status).toBe(200);
      const replayBody = (await replayed.json()) as { results: { matched: boolean }[] };
      expect(replayBody.results).toEqual([expect.objectContaining({ matched: true })]);
      expect(server.getTrace()).toHaveLength(1);
    });

    it('再生中の並行GETをトレースから除外せず、POSTは本文なしで再生しない', async () => {
      const ir = parseCSharpToIR(sampleDto);
      server = await startEdgeMockServer(ir, {
        port: 0,
        defaultProfile: 'happy',
        defaultLatencyMs: 80,
      });

      const seed = await fetch(`${server.url}/api/orders?__mode=single`, {
        headers: { 'X-Mock-Latency': '0' },
      });
      await seed.arrayBuffer();
      const trace = server.getTrace();

      const replayPromise = server.replayTrace(trace);
      const concurrent = await fetch(`${server.url}/api/orders?__mode=single`, {
        headers: { 'X-Mock-Latency': '0', 'X-Mock-Case': 'OrderDto__CustomerName__surrogate_pair_kanji' },
      });
      await concurrent.arrayBuffer();
      await replayPromise;

      expect(server.getTrace()).toHaveLength(2);

      await fetch(`${server.url}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Mock-Latency': '0' },
        body: JSON.stringify({ CustomerName: '再生対象外', Amount: 10 }),
      });
      const unsupported = await server.replayTrace(server.getTrace().slice(-1));
      expect(unsupported).toEqual([
        expect.objectContaining({
          matched: false,
          reason: 'request body is not retained; only GET traces can be replayed',
        }),
      ]);
    });
  });
});
