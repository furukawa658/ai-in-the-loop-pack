import type { EdgeVectorCase, UnifiedFieldIR } from '../types.js';

export function buildHappyValue(field: UnifiedFieldIR): unknown {
  if (field.isArray) {
    const elemField: UnifiedFieldIR = {
      ...field,
      type: field.elementType ?? 'string',
      isArray: false,
    };
    const count = Math.max(1, field.constraints.minItems ?? 1);
    return Array.from({ length: count }, () => buildHappyValue(elemField));
  }

  switch (field.type) {
    case 'integer': {
      const min = field.constraints.min ?? 1;
      return field.constraints.exclusiveMin ? min + 1 : Math.max(min, 1);
    }
    case 'number': {
      const min = field.constraints.min ?? 100;
      return field.constraints.exclusiveMin ? min + 0.01 : Math.max(min, 100);
    }
    case 'boolean':
      return true;
    case 'datetime':
      return '2026-04-01T10:00:00+09:00';
    case 'uuid':
      return '550e8400-e29b-41d4-a716-446655440000';
    case 'enum':
      return field.constraints.enumValues?.[0] ?? 'ACTIVE';
    case 'string': {
      if (field.constraints.format === 'email') return 'valid.user@example.com';
      const minLen = field.constraints.minLength ?? 1;
      const base = '正常テスト文字列';
      return base.length >= minLen
        ? base.slice(0, field.constraints.maxLength ?? base.length)
        : 'a'.repeat(minLen);
    }
    case 'object':
      return {};
    default:
      return 'sample';
  }
}

export function buildFieldEdgeVectors(field: UnifiedFieldIR): EdgeVectorCase[] {
  const vectors: EdgeVectorCase[] = [];

  // MOCK-008: NULL / Undefined / 欠損（全フィールド共通）
  vectors.push({
    ruleId: 'MOCK-008',
    tag: 'explicit_null',
    profile: 'null-storm',
    value: null,
    description: `${field.name} に明示的な null を注入 (nullable=${field.nullable})`,
  });

  if (!field.required) {
    vectors.push({
      ruleId: 'MOCK-008',
      tag: 'omit_optional_key',
      profile: 'boundary',
      value: undefined,
      omitKey: true,
      description: `任意フィールド ${field.name} のキー自体を欠損させる`,
    });
  } else {
    vectors.push({
      ruleId: 'MOCK-008',
      tag: 'omit_required_key',
      profile: 'evil',
      value: undefined,
      omitKey: true,
      description: `必須フィールド ${field.name} のキーを意図的に欠損させる`,
    });
  }

  // 配列型の場合: MOCK-009
  if (field.isArray) {
    const elemField: UnifiedFieldIR = {
      ...field,
      type: field.elementType ?? 'string',
      isArray: false,
    };
    const happyElem = buildHappyValue(elemField);
    const maxItems = field.constraints.maxItems ?? 10;

    vectors.push(
      {
        ruleId: 'MOCK-009',
        tag: 'empty_array',
        profile: 'boundary',
        value: [],
        description: '空配列 [] (First() 例外や0件UI崩れを誘発)',
      },
      {
        ruleId: 'MOCK-009',
        tag: 'single_item_array',
        profile: 'boundary',
        value: [happyElem],
        description: '要素1件のみの配列 (単数/複数分岐の境界)',
      },
      {
        ruleId: 'MOCK-009',
        tag: 'max_items_plus_one',
        profile: 'evil',
        value: Array.from({ length: maxItems + 1 }, () => happyElem),
        description: `上限超過配列 (${maxItems + 1}件)`,
      },
      {
        ruleId: 'MOCK-009',
        tag: 'array_with_null_element',
        profile: 'null-storm',
        value: [happyElem, null, happyElem],
        description: '配列要素途中に null を混入',
      }
    );
    return vectors;
  }

  switch (field.type) {
    case 'integer':
      vectors.push(...buildIntegerVectors(field));
      break;
    case 'number':
      vectors.push(...buildNumberVectors(field));
      break;
    case 'string':
      vectors.push(...buildStringVectors(field));
      break;
    case 'datetime':
      vectors.push(...buildDateTimeVectors());
      break;
    case 'uuid':
      vectors.push(...buildUuidVectors());
      break;
    case 'enum':
      vectors.push(...buildEnumVectors(field));
      break;
    case 'boolean':
      vectors.push({
        ruleId: 'MOCK-001',
        tag: 'boolean_false',
        profile: 'boundary',
        value: false,
        description: 'boolean false 境界値',
      });
      break;
  }

  return vectors;
}

// MOCK-001: 整数境界
function buildIntegerVectors(field: UnifiedFieldIR): EdgeVectorCase[] {
  const cases: EdgeVectorCase[] = [
    { ruleId: 'MOCK-001', tag: 'zero', profile: 'boundary', value: 0, description: 'ゼロ値 (0除算・falsy判定バグ)' },
    { ruleId: 'MOCK-001', tag: 'negative_one', profile: 'boundary', value: -1, description: '負数境界 (-1)' },
    { ruleId: 'MOCK-001', tag: 'int32_max', profile: 'boundary', value: 2147483647, description: 'Int32.MaxValue (2,147,483,647)' },
    { ruleId: 'MOCK-001', tag: 'int32_overflow', profile: 'evil', value: 2147483648, description: 'Int32 オーバーフロー (2,147,483,648)' },
    { ruleId: 'MOCK-001', tag: 'js_max_safe_int', profile: 'evil', value: 9007199254740991, description: 'JS Number.MAX_SAFE_INTEGER' },
  ];

  if (field.constraints.min !== undefined) {
    const min = field.constraints.min;
    cases.push(
      { ruleId: 'MOCK-001', tag: 'exact_min', profile: 'boundary', value: min, description: `最小境界ちょうど (${min})` },
      { ruleId: 'MOCK-001', tag: 'below_min', profile: 'evil', value: min - 1, description: `最小境界未満 (${min - 1})` }
    );
  }
  if (field.constraints.max !== undefined) {
    const max = field.constraints.max;
    cases.push(
      { ruleId: 'MOCK-001', tag: 'exact_max', profile: 'boundary', value: max, description: `最大境界ちょうど (${max})` },
      { ruleId: 'MOCK-001', tag: 'above_max', profile: 'evil', value: max + 1, description: `最大境界超過 (${max + 1})` }
    );
  }
  return cases;
}

// MOCK-002: 浮動小数点・金額精度
function buildNumberVectors(field: UnifiedFieldIR): EdgeVectorCase[] {
  const cases: EdgeVectorCase[] = [
    { ruleId: 'MOCK-002', tag: 'zero_decimal', profile: 'boundary', value: 0.0, description: '金額ゼロ (0.00)' },
    { ruleId: 'MOCK-002', tag: 'sub_cent_precision', profile: 'boundary', value: 0.0001, description: '小数第4位微小値 (丸め誤差・スケール超過)' },
    { ruleId: 'MOCK-002', tag: 'ieee754_trap', profile: 'boundary', value: 0.1 + 0.2, description: 'IEEE 754 浮動小数点誤差 (0.30000000000000004)' },
    { ruleId: 'MOCK-002', tag: 'negative_cent', profile: 'evil', value: -0.01, description: 'マイナス端数 (-0.01)' },
    { ruleId: 'MOCK-002', tag: 'large_decimal', profile: 'boundary', value: 9999999999.99, description: '12桁金額上限 (decimal(12,2)境界)' },
  ];

  if (field.constraints.min !== undefined) {
    cases.push({
      ruleId: 'MOCK-002',
      tag: 'below_min_decimal',
      profile: 'evil',
      value: Number((field.constraints.min - 0.01).toFixed(2)),
      description: `最小金額未満 (${field.constraints.min - 0.01})`,
    });
  }
  if (field.constraints.max !== undefined) {
    cases.push({
      ruleId: 'MOCK-002',
      tag: 'above_max_decimal',
      profile: 'evil',
      value: Number((field.constraints.max + 0.01).toFixed(2)),
      description: `最大金額超過 (${field.constraints.max + 0.01})`,
    });
  }
  return cases;
}

// MOCK-003, MOCK-004, MOCK-005, MOCK-006: 文字列境界・サロゲートペア・機種依存文字・制御文字
function buildStringVectors(field: UnifiedFieldIR): EdgeVectorCase[] {
  const maxLen = field.constraints.maxLength ?? 50;
  const minLen = field.constraints.minLength ?? 0;

  const cases: EdgeVectorCase[] = [
    // MOCK-003: 長さ・空白
    { ruleId: 'MOCK-003', tag: 'empty_string', profile: 'boundary', value: '', description: '空文字列 ""' },
    { ruleId: 'MOCK-003', tag: 'half_spaces_only', profile: 'evil', value: '   ', description: '半角スペースのみ (IsNullOrWhiteSpace検証)' },
    { ruleId: 'MOCK-003', tag: 'fullwidth_space_only', profile: 'evil', value: '  ', description: '全角スペース U+3000 のみ (trim()漏れ検証)' },
    {
      ruleId: 'MOCK-003',
      tag: 'exact_max_length',
      profile: 'boundary',
      value: 'あ'.repeat(maxLen),
      description: `最大文字数ちょうど (${maxLen}文字)`,
    },
    {
      ruleId: 'MOCK-003',
      tag: 'max_length_plus_one',
      profile: 'evil',
      value: 'あ'.repeat(maxLen + 1),
      description: `最大文字数超過 (${maxLen + 1}文字 / DB切り捨て検証)`,
    },

    // MOCK-004: サロゲートペア・結合絵文字
    {
      ruleId: 'MOCK-004',
      tag: 'surrogate_pair_kanji',
      profile: 'boundary',
      value: '𠮷野家 𩸽定食 𠮟る',
      description: 'サロゲートペア漢字 (UTF-16 Lengthと文字数乖離)',
    },
    {
      ruleId: 'MOCK-004',
      tag: 'zwj_emoji_sequence',
      profile: 'evil',
      value: '👨‍👩‍👧‍👦👍🏽🇯🇵',
      description: 'ZWJ結合絵文字・肌色修飾子・国旗 (Substring破壊テスト)',
    },

    // MOCK-005: 日本語レガシー・機種依存文字・波ダッシュ問題
    {
      ruleId: 'MOCK-005',
      tag: 'cp932_vendor_chars',
      profile: 'boundary',
      value: '㈱テスト髙橋﨑山①㍉㍑',
      description: 'CP932機種依存文字 (丸囲み数字・はしご高・たつさき)',
    },
    {
      ruleId: 'MOCK-005',
      tag: 'wave_dash_vs_fullwidth_tilde',
      profile: 'boundary',
      value: '10:00〜18:00 / 10:00～18:00',
      description: '波ダッシュ(U+301C) と 全角チルダ(U+FF5E) の混在',
    },

    // MOCK-006: 制御文字・改行・インジェクション風
    {
      ruleId: 'MOCK-006',
      tag: 'crlf_and_tab',
      profile: 'evil',
      value: '1行目\r\n2行目\tタブ区切り,カンマ"引用符"',
      description: 'CRLF改行・タブ・カンマ・ダブルクォート (CSV/TSVインジェクション崩れ)',
    },
    {
      ruleId: 'MOCK-006',
      tag: 'null_byte_injection',
      profile: 'evil',
      value: 'test\u0000payload',
      description: 'NULLバイト U+0000 混入 (PostgreSQL/C# P/Invoke拒否テスト)',
    },
    {
      ruleId: 'MOCK-006',
      tag: 'xss_and_sqli_probe',
      profile: 'evil',
      value: `<script>alert('xss')</script>' OR '1'='1`,
      description: 'HTML/XSSタグおよびSQLメタ文字のサニタイズ確認',
    },
  ];

  if (minLen > 1) {
    cases.push({
      ruleId: 'MOCK-003',
      tag: 'below_min_length',
      profile: 'evil',
      value: 'a'.repeat(minLen - 1),
      description: `最小文字数未満 (${minLen - 1}文字)`,
    });
  }

  if (field.constraints.format === 'email') {
    cases.push(
      { ruleId: 'MOCK-003', tag: 'email_plus_tag', profile: 'boundary', value: 'user+tag.test@sub.example.co.jp', description: 'プラス記号・サブドメイン付きRFC準拠メール' },
      { ruleId: 'MOCK-003', tag: 'email_invalid_no_at', profile: 'evil', value: 'invalid-email-format.example.com', description: '@欠損メールアドレス' }
    );
  }

  return cases;
}

// MOCK-007: 日時・タイムゾーン境界
function buildDateTimeVectors(): EdgeVectorCase[] {
  return [
    {
      ruleId: 'MOCK-007',
      tag: 'jst_utc_date_rollover',
      profile: 'boundary',
      value: '2026-03-01T00:30:00+09:00',
      description: 'JST翌日00:30 = UTC前日15:30 (日付またぎ集計ズレ検証)',
    },
    {
      ruleId: 'MOCK-007',
      tag: 'end_of_day_jst',
      profile: 'boundary',
      value: '2026-12-31T23:59:59.999+09:00',
      description: '年末最終ミリ秒 (Between範囲漏れ検証)',
    },
    {
      ruleId: 'MOCK-007',
      tag: 'leap_year_feb29',
      profile: 'boundary',
      value: '2024-02-29T12:00:00+09:00',
      description: 'うるう年 2月29日 (AddYears(1)例外検証)',
    },
    {
      ruleId: 'MOCK-007',
      tag: 'csharp_datetime_min',
      profile: 'evil',
      value: '0001-01-01T00:00:00Z',
      description: 'C# DateTime.MinValue (SQL Server datetime範囲外例外)',
    },
    {
      ruleId: 'MOCK-007',
      tag: 'invalid_calendar_date',
      profile: 'evil',
      value: '2026-02-30T10:00:00+09:00',
      description: '存在しない日付 (2月30日)',
    },
  ];
}

// MOCK-010: UUID / Enum 境界
function buildUuidVectors(): EdgeVectorCase[] {
  return [
    {
      ruleId: 'MOCK-010',
      tag: 'guid_empty',
      profile: 'boundary',
      value: '00000000-0000-0000-0000-000000000000',
      description: 'Guid.Empty (未初期化IDすり抜け検証)',
    },
    {
      ruleId: 'MOCK-010',
      tag: 'uppercase_uuid',
      profile: 'boundary',
      value: '550E8400-E29B-41D4-A716-446655440000',
      description: '大文字UUID (大文字小文字区別文字列比較バグ検証)',
    },
    {
      ruleId: 'MOCK-010',
      tag: 'malformed_uuid',
      profile: 'evil',
      value: 'not-a-valid-uuid-string',
      description: '不正フォーマットUUID',
    },
  ];
}

function buildEnumVectors(field: UnifiedFieldIR): EdgeVectorCase[] {
  const values = field.constraints.enumValues ?? [];
  const cases: EdgeVectorCase[] = [];

  if (values.length > 0) {
    cases.push({
      ruleId: 'MOCK-010',
      tag: 'last_enum_member',
      profile: 'boundary',
      value: values[values.length - 1],
      description: `Enum 最終定義値 (${values[values.length - 1]})`,
    });
  }

  const isNumericEnum = values.some((v) => typeof v === 'number');
  cases.push({
    ruleId: 'MOCK-010',
    tag: 'undefined_enum_value',
    profile: 'evil',
    value: isNumericEnum ? 99999 : 'UNKNOWN_UNMAPPED_ENUM_VALUE',
    description: '未定義Enum値 (Enum.IsDefined / switch default漏れ検証)',
  });

  return cases;
}
