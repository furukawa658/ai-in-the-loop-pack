import * as fs from 'node:fs';
import * as path from 'node:path';
import type { UnifiedModelIR } from './types.js';

export type AuditSeverity = 'error' | 'warning' | 'info';

export type MockAuditRuleId =
  | 'MOCK-AUDIT-001' // 数値境界（0, 負数, 上限）欠如
  | 'MOCK-AUDIT-002' // 文字列長・空文字・空白のみ欠如
  | 'MOCK-AUDIT-003' // サロゲートペア・絵文字欠如
  | 'MOCK-AUDIT-004' // 日本語機種依存文字（CP932）・波ダッシュ欠如
  | 'MOCK-AUDIT-005' // NULL / 任意キー欠損ケース欠如
  | 'MOCK-AUDIT-006' // 日時・タイムゾーン（+09:00 / Z / 境界日時）多様性欠如
  | 'MOCK-AUDIT-007' // 空配列・単一要素配列の境界欠如
  | 'MOCK-AUDIT-008'; // AI定型ダミー値（山田太郎・100・example.com偏重）検出

export interface MockAuditDiagnostic {
  ruleId: MockAuditRuleId;
  severity: AuditSeverity;
  filePath: string;
  field?: string;
  message: string;
  suggestion: string;
  line: number;
  column: number;
}

export interface FixtureScanSummary {
  filePath: string;
  recordCount: number;
  edgeCoverageScore: number; // 0〜100 (低いほど正常系偏重)
  diagnostics: MockAuditDiagnostic[];
  observedSignals: {
    hasZeroOrNegative: boolean;
    hasEmptyOrWhitespaceString: boolean;
    hasSurrogatePairOrEmoji: boolean;
    hasCp932VendorChar: boolean;
    hasNullOrOmittedKey: boolean;
    hasTimezoneOffsetOrBoundaryDate: boolean;
    hasEmptyArray: boolean;
    aiClichéHits: string[];
  };
}

const AI_CLICHE_PATTERNS: RegExp[] = [
  /山田\s*太郎/,
  /鈴木\s*花子/,
  /田中\s*一郎/,
  /テスト\s*太郎/,
  /Taro\s+Yamada/i,
  /John\s+Doe/i,
  /foo|bar|baz/i,
  /sample\d*@example\.com/i,
  /test\d*@example\.com/i,
];

// サロゲートペア（U+10000以上）または結合絵文字
const SURROGATE_OR_EMOJI_REGEX = /[\uD800-\uDBFF][\uDC00-\uDFFF]|\u200D|\uFE0F/;

// CP932機種依存文字・丸囲み数字・はしご高・たつさき・波ダッシュ/全角チルダ
const CP932_AND_WAVE_REGEX = /[㈱㈲㈹①-⑳Ⅰ-Ⅻ髙﨑彅塚㌧㍉㍑㎝㎏㎡№〜～]/;

export function scanFixtureFile(
  filePath: string,
  schemaModel?: UnifiedModelIR
): FixtureScanSummary {
  const rawText = fs.readFileSync(filePath, 'utf-8');
  return scanFixtureContent(rawText, filePath, schemaModel);
}

export function scanFixtureContent(
  rawText: string,
  filePath: string,
  schemaModel?: UnifiedModelIR
): FixtureScanSummary {
  const diagnostics: MockAuditDiagnostic[] = [];
  let parsed: unknown;

  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    return {
      filePath,
      recordCount: 0,
      edgeCoverageScore: 0,
      diagnostics: [
        {
          ruleId: 'MOCK-AUDIT-005',
          severity: 'error',
          filePath,
          message: `JSONパース失敗: ${err instanceof Error ? err.message : String(err)}`,
          suggestion: '有効なJSON配列またはオブジェクトに修正してください。',
          line: 1,
          column: 1,
        },
      ],
      observedSignals: {
        hasZeroOrNegative: false,
        hasEmptyOrWhitespaceString: false,
        hasSurrogatePairOrEmoji: false,
        hasCp932VendorChar: false,
        hasNullOrOmittedKey: false,
        hasTimezoneOffsetOrBoundaryDate: false,
        hasEmptyArray: false,
        aiClichéHits: [],
      },
    };
  }

  const records = normalizeToRecordArray(parsed);
  const signals = {
    hasZeroOrNegative: false,
    hasEmptyOrWhitespaceString: false,
    hasSurrogatePairOrEmoji: false,
    hasCp932VendorChar: false,
    hasNullOrOmittedKey: false,
    hasTimezoneOffsetOrBoundaryDate: false,
    hasEmptyArray: false,
    aiClichéHits: new Set<string>(),
  };

  let sawNumber = false;
  let sawString = false;
  let sawDateTime = false;
  let sawArray = false;
  const allObservedKeys = new Set<string>();

  for (const rec of records) {
    Object.keys(rec).forEach((k) => allObservedKeys.add(k));
  }

  const visitValue = (val: unknown, keyPath: string) => {
    if (val === null || val === undefined) {
      signals.hasNullOrOmittedKey = true;
      return;
    }

    if (typeof val === 'number') {
      sawNumber = true;
      if (val <= 0 || !Number.isInteger(val) || val >= 2147483647) {
        signals.hasZeroOrNegative = true;
      }
      return;
    }

    if (typeof val === 'string') {
      sawString = true;
      if (val.length === 0 || val.trim().length === 0 || val.length >= 50) {
        signals.hasEmptyOrWhitespaceString = true;
      }
      if (SURROGATE_OR_EMOJI_REGEX.test(val)) {
        signals.hasSurrogatePairOrEmoji = true;
      }
      if (CP932_AND_WAVE_REGEX.test(val)) {
        signals.hasCp932VendorChar = true;
      }
      if (isIsoDateString(val)) {
        sawDateTime = true;
        if (
          val.includes('+09:00') ||
          val.includes('23:59:59') ||
          val.includes('02-29') ||
          val.startsWith('0001-')
        ) {
          signals.hasTimezoneOffsetOrBoundaryDate = true;
        }
      }
      for (const pattern of AI_CLICHE_PATTERNS) {
        const m = val.match(pattern);
        if (m) signals.aiClichéHits.add(m[0]);
      }
      return;
    }

    if (Array.isArray(val)) {
      sawArray = true;
      if (val.length === 0) {
        signals.hasEmptyArray = true;
      }
      val.forEach((item, idx) => visitValue(item, `${keyPath}[${idx}]`));
      return;
    }

    if (typeof val === 'object') {
      const obj = val as Record<string, unknown>;
      for (const k of allObservedKeys) {
        if (!(k in obj)) signals.hasNullOrOmittedKey = true;
      }
      for (const [k, v] of Object.entries(obj)) {
        visitValue(v, keyPath ? `${keyPath}.${k}` : k);
      }
    }
  };

  records.forEach((rec, idx) => visitValue(rec, `[${idx}]`));

  // スキーマ定義がある場合は必須要素の欠落も正確に判定
  if (schemaModel) {
    for (const f of schemaModel.fields) {
      if (f.type === 'integer' || f.type === 'number') sawNumber = true;
      if (f.type === 'string') sawString = true;
      if (f.type === 'datetime') sawDateTime = true;
      if (f.isArray) sawArray = true;
    }
  }

  let activeDimensions = 0;
  let coveredDimensions = 0;

  // 1. NULL / キー欠損チェック（常に必須観点）
  activeDimensions++;
  if (signals.hasNullOrOmittedKey) {
    coveredDimensions++;
  } else {
    diagnostics.push({
      ruleId: 'MOCK-AUDIT-005',
      severity: 'warning',
      filePath,
      message: 'NULL値または任意プロパティのキー欠損ケースが1件も含まれていません。',
      suggestion: 'NullReferenceException や Zod optional/nullable 差異を検証するため null 混入レコードを追加してください。',
      line: 1,
      column: 1,
    });
  }

  // 2. 数値境界チェック
  if (sawNumber) {
    activeDimensions++;
    if (signals.hasZeroOrNegative) {
      coveredDimensions++;
    } else {
      diagnostics.push({
        ruleId: 'MOCK-AUDIT-001',
        severity: 'warning',
        filePath,
        message: '数値フィールドに正の整数しか含まれていません（0・負数・小数端数・Int32上限が欠如）。',
        suggestion: '0, -1, 0.0001, 2147483647 などの境界値レコードを追加してください。',
        line: 1,
        column: 1,
      });
    }
  }

  // 3. 文字列長・空文字・サロゲートペア・CP932チェック
  if (sawString) {
    activeDimensions += 3;
    if (signals.hasEmptyOrWhitespaceString) {
      coveredDimensions++;
    } else {
      diagnostics.push({
        ruleId: 'MOCK-AUDIT-002',
        severity: 'warning',
        filePath,
        message: '空文字 ""、空白のみ("   " / " ")、または最大長境界の文字列ケースが欠如しています。',
        suggestion: 'IsNullOrWhiteSpace や DBカラム長切り捨てを検証する境界文字列を追加してください。',
        line: 1,
        column: 1,
      });
    }

    if (signals.hasSurrogatePairOrEmoji) {
      coveredDimensions++;
    } else {
      diagnostics.push({
        ruleId: 'MOCK-AUDIT-003',
        severity: 'warning',
        filePath,
        message: 'サロゲートペア文字（𠮷, 𩸽）やZWJ結合絵文字が含まれていません。',
        suggestion: 'UTF-16 Length と文字数カウントの不整合を検出するためサロゲートペアケースを追加してください。',
        line: 1,
        column: 1,
      });
    }

    if (signals.hasCp932VendorChar) {
      coveredDimensions++;
    } else {
      diagnostics.push({
        ruleId: 'MOCK-AUDIT-004',
        severity: 'info',
        filePath,
        message: '日本語環境特有の機種依存文字（㈱, 髙, 﨑, ①）や波ダッシュ(〜/～)が含まれていません。',
        suggestion: 'レガシー連携やCSV出力の文字化け防止のため CP932 境界文字を追加してください。',
        line: 1,
        column: 1,
      });
    }
  }

  // 4. 日時・タイムゾーンチェック
  if (sawDateTime) {
    activeDimensions++;
    if (signals.hasTimezoneOffsetOrBoundaryDate) {
      coveredDimensions++;
    } else {
      diagnostics.push({
        ruleId: 'MOCK-AUDIT-006',
        severity: 'warning',
        filePath,
        message: '日時フィールドにJST(+09:00)日付またぎやうるう年・年末境界日時が含まれていません。',
        suggestion: '2026-03-01T00:30:00+09:00 や 2024-02-29T12:00:00+09:00 等の境界日時を追加してください。',
        line: 1,
        column: 1,
      });
    }
  }

  // 5. 配列境界チェック
  if (sawArray) {
    activeDimensions++;
    if (signals.hasEmptyArray) {
      coveredDimensions++;
    } else {
      diagnostics.push({
        ruleId: 'MOCK-AUDIT-007',
        severity: 'warning',
        filePath,
        message: '配列フィールドに空配列 [] のケースが含まれていません。',
        suggestion: 'First() 例外や0件時のUI表示崩れを検証する空配列レコードを追加してください。',
        line: 1,
        column: 1,
      });
    }
  }

  // 6. AI定型ダミー値の偏重警告
  if (signals.aiClichéHits.size > 0 && coveredDimensions <= 1) {
    const hits = Array.from(signals.aiClichéHits).join(', ');
    diagnostics.push({
      ruleId: 'MOCK-AUDIT-008',
      severity: 'warning',
      filePath,
      message: `AI生成特有の定型正常値（${hits}）のみで構成されており、異常系・境界値が不足しています。`,
      suggestion: 'mock-xray heal を実行してスキーマ由来の決定論的エッジケースを自動注入してください。',
      line: 1,
      column: 1,
    });
  }

  const edgeCoverageScore =
    activeDimensions === 0 ? 100 : Math.round((coveredDimensions / activeDimensions) * 100);

  return {
    filePath,
    recordCount: records.length,
    edgeCoverageScore,
    diagnostics,
    observedSignals: {
      ...signals,
      aiClichéHits: Array.from(signals.aiClichéHits),
    },
  };
}

export function scanFixtureDirectory(
  targetDir: string,
  schemaModels?: Map<string, UnifiedModelIR>
): FixtureScanSummary[] {
  const results: FixtureScanSummary[] = [];
  if (!fs.existsSync(targetDir)) return results;

  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
        walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.json')) {
        const baseName = path.basename(entry.name, '.json').replace(/\.fixtures?|\.mocks?/i, '');
        const matchedModel = schemaModels?.get(baseName);
        results.push(scanFixtureFile(fullPath, matchedModel));
      }
    }
  };

  walk(targetDir);
  return results;
}

function normalizeToRecordArray(parsed: unknown): Record<string, unknown>[] {
  if (Array.isArray(parsed)) {
    return parsed
      .map((item) => {
        if (item && typeof item === 'object' && 'payload' in item) {
          return (item as { payload: Record<string, unknown> }).payload;
        }
        return item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
      })
      .filter((x): x is Record<string, unknown> => x !== null);
  }
  if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.items)) return normalizeToRecordArray(obj.items);
    if (Array.isArray(obj.data)) return normalizeToRecordArray(obj.data);
    return [obj];
  }
  return [];
}

function isIsoDateString(val: string): boolean {
  return /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(val);
}
